#!/usr/bin/env python3
"""Convert local authored HTML into Board blocks without executing its scripts.

Original files are retained. Figure adapters are explicit inputs, never guessed
from arbitrary script text. Run against a new staging directory, then register
artifact.json with the normal Board CLI after reviewing migration-report.json.
"""
from __future__ import annotations

import argparse
import base64
import copy
import hashlib
import html
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import shutil
import subprocess
import urllib.parse
from datetime import datetime, timezone

VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'}
IGNORE = {'script', 'style', 'link', 'meta', 'title', 'noscript', 'template', 'button', 'input', 'select', 'option', 'textarea'}
INLINE = {'a', 'abbr', 'b', 'br', 'code', 'em', 'i', 'kbd', 'mark', 'q', 's', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u'}
IMAGE_EXT = {'.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'}


class Node:
    def __init__(self, tag, attrs=None, parent=None, start=0, end=None, text=''):
        self.tag, self.attrs, self.parent = tag, dict(attrs or []), parent
        self.children, self.start, self.end, self.data = [], start, end, text

    def descendants(self, tag=None):
        for child in self.children:
            if tag is None or child.tag == tag:
                yield child
            yield from child.descendants(tag)

    def text_nodes(self):
        return [n for n in self.descendants('#text') if n.data.strip()]

    def text(self):
        return ' '.join(n.data.strip() for n in self.text_nodes())

    def first(self, tag):
        return next(self.descendants(tag), None)


class Tree(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.source = source
        self.lines = [0]
        self.lines.extend(m.end() for m in re.finditer('\n', source))
        self.root = Node('root', end=len(source))
        self.stack = [self.root]
        self.feed(source)
        self.close()

    def source_offset(self):
        line, col = self.getpos()
        return self.lines[line - 1] + col

    def handle_starttag(self, tag, attrs):
        at = self.source_offset()
        node = Node(tag, attrs, self.stack[-1], at, at + len(self.get_starttag_text()) if tag in VOID else None)
        self.stack[-1].children.append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                end = self.source.find('>', self.source_offset()) + 1
                self.stack[i].end = end
                del self.stack[i:]
                break

    def handle_data(self, data):
        self.stack[-1].children.append(Node('#text', parent=self.stack[-1], start=self.source_offset(), text=data))

    def raw(self, node):
        if node.end is None:
            raise ValueError(f'Unclosed source element: {node.tag}')
        return self.source[node.start:node.end]


def slug(value, default='block'):
    value = re.sub(r'[^a-z0-9]+', '-', value.lower()).strip('-')
    return (value or default)[:58].rstrip('-')


def normalized(value):
    return re.sub(r'\s+', ' ', value).strip()


def relative(value):
    if not value or re.search(r'[\\\x00-\x1f\x7f]', value) or value.startswith('/') or any(x in ('', '.', '..') for x in value.split('/')):
        raise ValueError(f'Invalid relative asset path: {value!r}')
    return value


def plain(node):
    if node.tag == '#text':
        return node.data
    if node.tag in IGNORE:
        return ''
    if node.tag == 'br':
        return '\n'
    text = ''.join(plain(c) for c in node.children)
    if node.tag == 'sup':
        return '^(' + text + ')'
    if node.tag == 'sub':
        return '_(' + text + ')'
    return text


def inline(node):
    if node.tag == '#text':
        return re.sub(r'\s+', ' ', node.data).replace('\\', '\\\\').replace('*', '\\*').replace('[', '\\[').replace(']', '\\]')
    if node.tag in IGNORE:
        return ''
    if node.tag == 'br':
        return '  \n'
    if node.tag in ('code', 'kbd'):
        text = plain(node)
        fence = '`' * max(1, max([len(x) for x in re.findall(r'`+', text)] or [0]) + 1)
        return fence + text + fence
    text = ''.join(inline(c) for c in node.children)
    if node.tag == 'sup':
        return '^(' + text + ')'
    if node.tag == 'sub':
        return '\\_(' + text + ')'
    if node.tag in ('b', 'strong'):
        return '**' + text.strip() + '**'
    if node.tag in ('em', 'i'):
        return '*' + text.strip() + '*'
    if node.tag == 'a':
        href = node.attrs.get('href', '')
        if href.startswith(('https://', 'http://', 'mailto:', '#')):
            return '[' + text.strip() + '](' + href.replace(' ', '%20').replace(')', '%29') + ')'
        if href and not urllib.parse.urlsplit(href).scheme:
            return '[' + text.strip() + '](asset:' + href.replace(' ', '%20').replace(')', '%29') + ')'
    if node.tag == 'q':
        return '“' + text + '”'
    return text


def markdown_list(node):
    lines = []
    for i, item in enumerate(child for child in node.children if child.tag == 'li'):
        prefix = (str(i + 1) + '. ') if node.tag == 'ol' else '- '
        text = ''.join(inline(child) for child in item.children if child.tag not in ('ul', 'ol')).strip()
        lines.append(prefix + text)
        for child in item.children:
            if child.tag in ('ul', 'ol'):
                lines.extend(' ' * len(prefix) + line for line in markdown_list(child).split('\n'))
    return '\n'.join(lines)


class Assets:
    def __init__(self, source, output, mapping):
        self.source, self.output = source, output
        self.mapping = {relative(k): Path(v) for k, v in mapping.items()}
        self.copied, self.measurements = {}, {}
        for name, path in self.mapping.items():
            self.copy(name, path)

    def copy(self, name, source):
        relative(name)
        if not source.is_file():
            raise ValueError(f'Missing published asset: {name}')
        target = self.output / name
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists() and target.read_bytes() != source.read_bytes():
            raise ValueError(f'Asset collision: {name}')
        if not target.exists():
            shutil.copyfile(source, target)
        self.copied[name] = source
        return name

    def resolve(self, src):
        if src.startswith('data:'):
            meta, data = src.split(',', 1)
            mime = meta[5:].split(';')[0]
            ext = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/svg+xml': '.svg', 'video/mp4': '.mp4', 'video/webm': '.webm'}.get(mime)
            if not ext:
                raise ValueError('Unsupported embedded media')
            blob = base64.b64decode(data, validate=True) if ';base64' in meta else urllib.parse.unquote_to_bytes(data)
            name = 'media/' + hashlib.sha256(blob).hexdigest()[:20] + ext
            target = self.output / name; target.parent.mkdir(parents=True, exist_ok=True); target.write_bytes(blob)
            return name
        parsed = urllib.parse.urlsplit(src)
        if parsed.scheme or parsed.netloc:
            raise ValueError(f'Remote media needs an explicit local copy: {src[:150]}')
        name = relative(urllib.parse.unquote(parsed.path))
        if name in self.copied:
            return name
        return self.copy(name, self.source.parent / name)

    def measure(self, name):
        if name in self.measurements:
            return self.measurements[name]
        path = self.output / name
        if path.suffix.lower() == '.svg':
            root = Tree(path.read_text()).root.first('svg')
            if root is None:
                raise ValueError('SVG has no root')
            box = re.split(r'[ ,]+', root.attrs.get('viewbox', '').strip())
            if len(box) == 4:
                width, height = float(box[2]), float(box[3])
            else:
                width = float(re.sub(r'px$', '', root.attrs.get('width', '0')))
                height = float(re.sub(r'px$', '', root.attrs.get('height', '0')))
            value = {'width': round(width), 'height': round(height)}
        else:
            result = subprocess.run(['ffprobe', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', str(path)], capture_output=True, text=True, timeout=30, check=True)
            data = json.loads(result.stdout)
            stream = next((s for s in data.get('streams', []) if s.get('width') and s.get('height')), None)
            if not stream:
                raise ValueError(f'Media has no dimensions: {name}')
            value = {'width': stream['width'], 'height': stream['height']}
            if data.get('format', {}).get('duration'):
                value['duration'] = float(data['format']['duration'])
        if value['width'] <= 0 or value['height'] <= 0:
            raise ValueError(f'Invalid media dimensions: {name}')
        self.measurements[name] = value
        return value


def vtt_time(seconds):
    ms = round(seconds * 1000)
    return f'{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02}.{ms % 1000:03}'


class Converter:
    def __init__(self, source, output, manifest, mapping, figures):
        self.source, self.output, self.manifest = source, output, copy.deepcopy(manifest)
        self.tree = Tree(source.read_text())
        self.body = self.tree.root.first('body') or self.tree.root
        self.assets = Assets(source, output, mapping)
        self.figures = figures
        self.blocks, self.ids, self.covered, self.excluded, self.notes = [], set(), set(), set(), []
        self.title = None
        self.lead = None
        self.questions = []
        self.timing = None
        for script in self.tree.root.descendants('script'):
            if script.attrs.get('id') == 'timing':
                self.timing = json.loads(''.join(n.data for n in script.children))
        self.video_blocks = []
        self.anchors = {}
        self.question_groups = {}
        for field in self.body.descendants('textarea'):
            if 'readonly' in field.attrs or field.attrs.get('id') == 'fallback':
                continue
            candidate = field.parent
            while candidate and candidate is not self.body:
                fields = [n for n in candidate.descendants('textarea') if 'readonly' not in n.attrs]
                if len(fields) == 1 and (candidate.first('h3') or candidate.first('label')):
                    self.question_groups[candidate] = field
                    break
                candidate = candidate.parent

    def identifier(self, text):
        base = slug(text); value = base; i = 2
        while value in self.ids:
            value = base[:54] + '-' + str(i); i += 1
        self.ids.add(value)
        return value

    def mark(self, node):
        if node.tag == '#text':
            self.covered.add(id(node))
        else:
            self.covered.update(id(n) for n in node.text_nodes())

    def exclude(self, node):
        self.excluded.update(id(n) for n in node.text_nodes())

    def emit(self, value, node=None):
        value['id'] = self.identifier(value.pop('_id', value.get('text', value.get('type', 'block'))))
        self.blocks.append(value)
        if node:
            self.mark(node)
            if node.attrs.get('id'):
                prefix = 's-' if value['type'] == 'heading' else 'b-'
                self.anchors[node.attrs['id']] = prefix + value['id']
        return value

    def text(self, node, markdown=None):
        markdown = (markdown if markdown is not None else inline(node)).strip()
        if markdown:
            for name in re.findall(r'\]\(asset:([^)]*)\)', markdown):
                self.assets.resolve(urllib.parse.unquote(name))
            return self.emit({'type': 'text', 'markdown': markdown}, node)
        self.exclude(node)

    def question(self, group, field):
        title_node = group.first('h3') or group.first('label')
        title = normalized(plain(title_node)) if title_node else field.attrs.get('data-q', 'Your response')
        paragraphs = [inline(n).strip() for n in group.descendants('p') if inline(n).strip()]
        prompt = '\n\n'.join(paragraphs) or title
        source_id = field.attrs.get('id') or field.attrs.get('data-q')
        qid = source_id if source_id and re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}', source_id) else slug(source_id or title)
        if any(q['id'] == qid for q in self.questions):
            qid += '-' + str(len(self.questions) + 1)
        task = self.manifest['id'][:65] + '-' + qid[:24] + '-' + hashlib.sha256(qid.encode()).hexdigest()[:6]
        previous = next((q for q in self.manifest.get('questions', []) if q['id'] == qid and q['prompt'].strip() == prompt.strip()), None)
        question = copy.deepcopy(previous) if previous else {'id': qid, 'prompt': prompt[:4000], 'purpose': 'practice', 'intent': 'understanding',
                                                             'taskId': task, 'revealPolicy': 'review-only'}
        question['title'] = title[:180]
        self.questions.append(question)
        if len(prompt) > 4000:
            raise ValueError('A source question exceeds the registered prompt limit; split it deliberately.')
        self.emit({'type': 'question', 'questionId': qid, '_id': 'question-' + qid}, group)
        if field.attrs.get('id'):
            self.anchors[field.attrs['id']] = 'q-' + qid

    def video(self, node, parent=None):
        child = node.first('source')
        src = node.attrs.get('src') or (child.attrs.get('src') if child else None)
        if not src:
            raise ValueError('Video has no local source')
        name = self.assets.resolve(src); size = self.assets.measure(name)
        value = {'type': 'video', 'src': name, 'mime': 'video/webm' if name.endswith('.webm') else 'video/mp4', **size, 'captions': []}
        if node.attrs.get('poster'):
            value['poster'] = self.assets.resolve(node.attrs['poster'])
        for track in node.descendants('track'):
            value['captions'].append({'src': self.assets.resolve(track.attrs['src']), 'lang': track.attrs.get('srclang', 'en'), 'label': track.attrs.get('label', 'Captions'), 'default': 'default' in track.attrs})
        if not value['captions'] and (self.source.parent / 'captions.vtt').is_file() and not self.video_blocks:
            value['captions'] = [{'src': self.assets.resolve('captions.vtt'), 'lang': 'en', 'label': 'English', 'default': True}]
        timing = self.timing if not self.video_blocks else None
        if timing:
            value['scenes'] = [{'id': slug(b.get('id', str(i))), 'title': str(b.get('chapter') or b.get('title') or b.get('id') or f'Scene {i + 1}')[:250], 'start': b['start'], **({'end': min(b['end'], size.get('duration', b['end']))} if 'end' in b else {})} for i, b in enumerate(timing.get('beats', []))]
            if timing.get('captions') and not value['captions']:
                caption_path = 'board-captions.vtt'
                cues = ['WEBVTT', '']
                for cue in timing['captions']:
                    cues.extend([f"{vtt_time(cue['start'])} --> {vtt_time(cue['end'])}", cue['text'], ''])
                (self.output / caption_path).write_text('\n'.join(cues))
                value['captions'] = [{'src': caption_path, 'lang': 'en', 'label': 'English', 'default': True}]
        figcaption = parent.first('figcaption') if parent else None
        if figcaption:
            value['caption'] = normalized(plain(figcaption)); self.mark(figcaption)
        value['description'] = value.get('caption') or self.lead or self.manifest.get('summary') or self.title or self.manifest['title']
        self.video_blocks.append(self.emit(value, node))

    def image(self, node):
        name = self.assets.resolve(node.attrs.get('src', ''))
        size = self.assets.measure(name)
        self.emit({'type': 'image', 'src': name, 'width': size['width'], 'height': size['height'], 'alt': node.attrs.get('alt') or self.title or self.manifest['title']}, node)

    def svg(self, node):
        if self.video_blocks and ('world' in node.attrs.get('class', '').split() or node.attrs.get('id') == 'world' or 'scene' in node.attrs.get('class', '').split()):
            self.mark(node)
            self.notes.append('The replay drawing is represented by its source video and scene controls.')
            return
        raw = self.tree.raw(node)
        if 'xmlns=' not in raw[:200]:
            raw = raw.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"', 1)
        styles = '\n'.join(''.join(x.data for x in style.children) for style in self.tree.root.descendants('style'))
        raw = raw.replace('>', '><style><![CDATA[' + styles.replace(']]>', ']]]]><![CDATA[>') + ']]></style>', 1)
        name = 'figures/' + hashlib.sha256(raw.encode()).hexdigest()[:16] + '.svg'
        path = self.output / name; path.parent.mkdir(parents=True, exist_ok=True); path.write_text(raw)
        size = self.assets.measure(name)
        if any(b.get('src') == name for b in self.blocks):
            self.mark(node); self.notes.append('Duplicate responsive drawing mapped to the same native image.'); return
        self.emit({'type': 'image', 'src': name, **size, 'alt': node.attrs.get('aria-label') or self.manifest['title'], 'wide': True}, node)

    def walk(self, node):
        if node.tag in IGNORE or node.attrs.get('id') in ('fallback', 'copystatus'):
            self.exclude(node); return
        if self.video_blocks and ('replaygrid' in node.attrs.get('class', '').split() or node.attrs.get('id') in ('stage', 'capture-stage')):
            self.mark(node)
            self.notes.append('Source replay controls and script-filled state panels map to the native video and its scenes.')
            if self.video_blocks[0].get('scenes') and 'replaygrid' in node.attrs.get('class', '').split():
                self.emit({'type': 'text', 'markdown': '[Replay with the video chapters](#b-' + self.video_blocks[0]['id'] + ').'})
            return
        if node in self.question_groups:
            self.question(node, self.question_groups[node]); return
        if node.tag == 'h1':
            if self.title is None:
                self.title = normalized(plain(node)); self.mark(node)
                if node.attrs.get('id'): self.anchors[node.attrs['id']] = 'ndoc-title'
                return
            self.emit({'type': 'heading', 'level': 2, 'text': normalized(plain(node))}, node); return
        if node.tag in ('h2', 'h3', 'h4', 'h5', 'h6'):
            if not normalized(plain(node)):
                self.exclude(node); return
            self.emit({'type': 'heading', 'level': 2 if node.tag == 'h2' else 3, 'text': normalized(plain(node)), '_id': node.attrs.get('id') or normalized(plain(node))}, node); return
        if node.tag == 'figure' and node.attrs.get('id') in self.figures:
            value = copy.deepcopy(self.figures[node.attrs['id']]); self.emit(value, node); return
        if node.tag == 'figure' and 'fig' in node.attrs.get('class', '').split() and 'Fig.create(' in self.tree.source:
            raise ValueError('Interactive figure needs its declared adapter: ' + node.attrs.get('id', 'unknown'))
        if node.tag == 'figure' and node.first('video'):
            self.video(node.first('video'), node)
            for child in node.children:
                if child.tag not in ('video', 'figcaption', '#text'):
                    self.walk(child)
            return
        if node.tag == 'video':
            self.video(node); return
        if node.tag == 'img':
            if not node.attrs.get('src') and not node.attrs.get('alt') and self.video_blocks:
                self.exclude(node); self.notes.append('Empty source still-image placeholder maps to the source video.'); return
            self.image(node); return
        if node.tag == 'svg':
            self.svg(node); return
        if node.tag == 'canvas' or node.tag == 'iframe':
            raise ValueError('A dynamic canvas or external embed needs an explicit figure adapter.')
        if node.tag == 'pre':
            text = ''.join(n.data for n in node.descendants('#text'))
            if not text.strip():
                self.exclude(node); return
            fence = '`' * max(3, max([len(x) for x in re.findall(r'`+', text)] or [0]) + 1)
            self.text(node, f'{fence}\n{text.strip(chr(10))}\n{fence}'); return
        if node.tag in ('ul', 'ol'):
            self.text(node, markdown_list(node)); return
        if node.tag == 'table':
            rows = [[inline(cell).strip().replace('|', '\\|').replace('\n', ' ') for cell in row.children if cell.tag in ('td', 'th')] for row in node.descendants('tr')]
            rows = [r for r in rows if r]
            if rows:
                width = max(map(len, rows)); rows = [r + [''] * (width - len(r)) for r in rows]
                lines = ['| ' + ' | '.join(rows[0]) + ' |', '| ' + ' | '.join(['---'] * width) + ' |']
                lines.extend('| ' + ' | '.join(row) + ' |' for row in rows[1:])
                self.text(node, '\n'.join(lines))
            return
        if node.tag in ('p', 'blockquote', 'figcaption', 'summary'):
            if self.lead is None and set(node.attrs.get('class', '').split()) & {'lede', 'lead', 'dek'}:
                self.lead = normalized(plain(node)); self.mark(node); return
            if 'eyebrow' in node.attrs.get('class', '').split():
                self.exclude(node); self.notes.append('Source eyebrow retained in the original; the Board owns page chrome.'); return
            text = inline(node).strip()
            if 'copy' in text.lower() and ('answers' in text.lower() or 'chat' in text.lower()) and 'small' in node.attrs.get('class', '').split():
                self.exclude(node); self.notes.append('Copy-to-chat instructions replaced by native answer controls.'); return
            self.text(node, ('> ' if node.tag == 'blockquote' else '') + text); return
        if node.tag == '#text':
            if node.data.strip():
                self.text(node, inline(node))
            return
        pending = []
        def flush():
            if pending:
                text = ''.join(inline(n) for n in pending).strip()
                if text:
                    self.emit({'type': 'text', 'markdown': text})
                    for item in pending:
                        if item.tag == '#text': self.covered.add(id(item))
                        else: self.mark(item)
                pending.clear()
        for child in node.children:
            if child.tag in INLINE or child.tag == '#text':
                pending.append(child)
            else:
                flush(); self.walk(child)
        flush()

    def convert(self):
        self.walk(self.body)
        if not self.blocks:
            raise ValueError('The source has no static narrative; provide a source-specific adapter.')
        scripts = '\n'.join(''.join(n.data for n in script.children) for script in self.tree.root.descendants('script'))
        if not self.video_blocks and not self.figures and re.search(r'\.textContent\s*=|\.innerHTML\s*=|\.appendChild\(|\.insertAdjacentHTML\(', scripts):
            raise ValueError('A script-driven document needs an explicit source-specific adapter; static HTML is not its complete content.')
        self.manifest['entry'] = 'index.html'
        self.manifest['document'] = 'document.json'
        if self.title:
            self.manifest['title'] = self.title[:180]
        if self.lead and not self.manifest.get('summary'):
            self.manifest['summary'] = self.lead[:3000]
        if self.questions:
            self.manifest['questions'] = self.questions
        for block in self.blocks:
            if block['type'] == 'text':
                for old, new in self.anchors.items():
                    block['markdown'] = block['markdown'].replace('](#' + old + ')', '](#' + new + ')')
        for q in self.manifest.get('questions', []):
            if not any(b.get('questionId') == q['id'] for b in self.blocks):
                self.emit({'type': 'question', 'questionId': q['id'], '_id': 'question-' + q['id']})
        eligible = []
        for node in self.body.text_nodes():
            if id(node) in self.excluded:
                continue
            parent = node.parent
            while parent and parent is not self.body and parent.tag not in IGNORE:
                parent = parent.parent
            if parent and parent.tag in IGNORE:
                continue
            eligible.append(node)
        missing = [node for node in eligible if id(node) not in self.covered]
        if missing:
            raise ValueError('Unmapped source text: ' + repr(' '.join(n.data for n in missing)[:300]))
        chars = sum(len(normalized(n.data)) for n in eligible)
        lang = (self.tree.root.first('html').attrs.get('lang', 'en') if self.tree.root.first('html') else 'en')
        doc = {'schema': 'master-board.document/1', 'lang': lang, 'blocks': self.blocks,
               'source': {'entry': 'index.html', 'convertedAt': datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'), 'converter': 'board-native-html/1', 'coverage': {'sourceChars': chars, 'placedChars': chars}}}
        if self.lead:
            doc['lead'] = self.lead
        shutil.copyfile(self.source, self.output / 'index.html')
        (self.output / 'document.json').write_text(json.dumps(doc, ensure_ascii=False, indent=2))
        (self.output / 'artifact.json').write_text(json.dumps(self.manifest, ensure_ascii=False, indent=2))
        return {'title': self.manifest['title'], 'blocks': len(self.blocks), 'questions': len(self.manifest.get('questions', [])), 'sourceChars': chars, 'unmappedChars': 0, 'notes': sorted(set(self.notes)), 'assets': sorted(self.assets.copied)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--manifest', required=True, type=Path)
    parser.add_argument('--assets', type=Path)
    parser.add_argument('--figures', type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=False)
    assets = json.loads(args.assets.read_text()) if args.assets else {}
    figures = json.loads(args.figures.read_text()) if args.figures else {}
    report = Converter(args.source, args.output, json.loads(args.manifest.read_text()), assets, figures).convert()
    (args.output.parent / (args.output.name + '-migration-report.json')).write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    main()
