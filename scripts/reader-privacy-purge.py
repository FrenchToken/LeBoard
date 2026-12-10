#!/usr/bin/env python3
"""Purge excluded Reader derivatives. Journal contains identities and counts only.

Original interactive/automation transcripts and Git history are not rewritten.
Run --plan first. --apply requires Reader and Tutor disabled and no live child.
"""
from contextlib import closing
from datetime import datetime, timezone
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import importlib.util as _paths_import
_paths_spec = _paths_import.spec_from_file_location("board_paths", Path(__file__).with_name("board-paths.py"))
_paths_module = _paths_import.module_from_spec(_paths_spec)
_paths_spec.loader.exec_module(_paths_module)
personal_roots = _paths_module.personal_roots

import re
import shutil
import sqlite3
import uuid

spec = importlib.util.spec_from_file_location("automation_policy", Path(__file__).with_name("reader-automation-policy.py"))
automation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(automation)
UUID = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")


def connect(path, write=False):
    db = sqlite3.connect(path.as_uri() + ("?mode=rw" if write else "?mode=ro"), uri=True, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA temp_store=MEMORY")
    return db


def tables(db):
    return {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def temp_ids(db, name, values):
    db.execute("CREATE TEMP TABLE " + name + "(id TEXT PRIMARY KEY)")
    db.executemany("INSERT OR IGNORE INTO " + name + " VALUES(?)", [(v,) for v in values])


def temp_sources(db,name,values):
    db.execute('CREATE TEMP TABLE '+name+'(provider TEXT,id TEXT,PRIMARY KEY(provider,id))')
    db.executemany('INSERT OR IGNORE INTO '+name+' VALUES(?,?)',list(values))


def alive(pid):
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def stores(roots):
    found = set()
    for root in roots:
        if not root.exists():
            continue
        for folder, names, files in os.walk(root, followlinks=False):
            names[:] = [n for n in names if n not in (".git", "node_modules", "dist", "bundles") and not (Path(folder) / n).is_symlink()]
            for name in files:
                path = Path(folder) / name
                if path.is_symlink() or not re.search(r"\.(?:sqlite3?|db)(?:\.|$)", name) or name.endswith(("-wal", "-shm", "-journal")):
                    continue
                with path.open("rb") as stream:
                    if stream.read(16) == b"SQLite format 3\x00":
                        found.add(path.resolve())
    return sorted(found)


def inspect_store(path, excluded, seed_natives=()):
    with closing(connect(path)) as db:
        names = tables(db)
        temp_sources(db, "excluded_sessions", excluded)
        if {"batch_records", "batches", "files", "occurrences"}.issubset(names):
            # Propagate native ancestry before deleting its content.
            if "session_parents" in names:
                while True:
                    n = db.execute("INSERT OR IGNORE INTO excluded_sessions SELECT p.agent,p.session_id FROM session_parents p JOIN excluded_sessions x ON x.provider=p.agent AND x.id=p.parent_id").rowcount
                    if not n:
                        break
            sessions = [dict(r) for r in db.execute("SELECT DISTINCT agent provider,session_id id FROM files f WHERE EXISTS(SELECT 1 FROM excluded_sessions x WHERE x.provider=f.agent AND x.id=f.session_id) UNION SELECT agent provider,session_id id FROM batches b WHERE EXISTS(SELECT 1 FROM excluded_sessions x WHERE x.provider=b.agent AND x.id=b.session_id)")]
            batch_ids = [r[0] for r in db.execute("SELECT id FROM batches b WHERE EXISTS(SELECT 1 FROM excluded_sessions x WHERE x.provider=b.agent AND x.id=b.session_id)")]
            return {"kind": "source", "sessionIds": sessions, "batchIds": batch_ids}
        if "personal_reader_batches" not in names:
            return None
        batches = [dict(r) for r in db.execute("SELECT DISTINCT b.id,b.state,json_array_length(json_extract(b.payload,'$.observations')) observations FROM personal_reader_batches b,json_each(b.payload,'$.batch.messages') m JOIN excluded_sessions x ON x.id=json_extract(m.value,'$.sessionId') AND x.provider=json_extract(m.value,'$.provider')")]
        temp_ids(db, "excluded_batches", [b["id"] for b in batches])
        source_ids=[r[0] for r in db.execute("SELECT DISTINCT json_extract(m.value,'$.sessionId') FROM personal_reader_batches b,json_each(b.payload,'$.batch.messages') m WHERE b.id IN (SELECT id FROM excluded_batches)")]
        invocations = [dict(r) for r in db.execute("SELECT id,status,json_extract(payload,'$.nativeSessionId') nativeId FROM reader_invocations WHERE batch_id IN (SELECT id FROM excluded_batches)")] if "reader_invocations" in names else []
        events = [dict(r) for r in db.execute("SELECT id,run_id FROM personal_agent_events WHERE type='reader-observations' AND json_extract(payload,'$.payload.batchId') IN (SELECT id FROM excluded_batches)")] if "personal_agent_events" in names else []
        temp_ids(db, "direct_runs", [e["run_id"] for e in events if e["run_id"]])
        natives = [r[0] for r in db.execute("SELECT DISTINCT json_extract(payload,'$.nativeId') FROM personal_agent_runs WHERE id IN (SELECT id FROM direct_runs)")] if "personal_agent_runs" in names else []
        inherited=set()
        if 'personal_agent_sessions' in names:
            rows=db.execute("SELECT native_id,previous_native_id,reason,retired_at FROM personal_agent_sessions WHERE role='tutor'").fetchall()
            known=set(natives)|set(seed_natives)
            while True:
                children=set()
                for row in rows:
                    clean_reset=row['reason']=='privacy-reset' or (row['reason']=='privacy-purge' and row['retired_at'] is None and not db.execute("SELECT 1 FROM personal_agent_runs WHERE json_extract(payload,'$.nativeId')=? LIMIT 1",(row['native_id'],)).fetchone())
                    if row['previous_native_id'] in known and not clean_reset:children.add(row['native_id'])
                children-=known
                if not children:break
                inherited.update(children);known.update(children)
            natives=sorted(set(natives)|inherited)
        temp_ids(db, "tainted_natives", natives)
        temp_ids(db,'inherited_natives',inherited)
        runs = [dict(r) for r in db.execute("SELECT r.id,json_extract(r.payload,'$.startedAt') startedAt FROM personal_agent_runs r WHERE json_extract(r.payload,'$.nativeId') IN (SELECT id FROM inherited_natives) OR (json_extract(r.payload,'$.nativeId') IN (SELECT id FROM tainted_natives) AND json_extract(r.payload,'$.startedAt') >= (SELECT min(json_extract(b.payload,'$.startedAt')) FROM personal_agent_runs b WHERE b.id IN (SELECT id FROM direct_runs) AND json_extract(b.payload,'$.nativeId')=json_extract(r.payload,'$.nativeId')))")] if natives else []
        temp_ids(db, "tainted_runs", [r["id"] for r in runs])
        cards = [r[0] for r in db.execute("SELECT id FROM input_requests WHERE json_extract(payload,'$.asker.runId') IN (SELECT id FROM tainted_runs)")] if "input_requests" in names else []
        extractions = [r[0] for r in db.execute("SELECT id FROM calendar_extractions c WHERE EXISTS(SELECT 1 FROM excluded_sessions x WHERE x.id=c.session_id AND x.provider=c.provider)")] if "calendar_extractions" in names else []
        return {"kind": "board", "batches": batches, "invocations": invocations, "events": events,
                "nativeIds": natives, "sourceSessionIds":source_ids,"runs": runs, "questionIds": cards, "extractionIds": extractions}


def quiescent(db):
    for role in ("reader", "tutor"):
        row = db.execute("SELECT payload FROM workflow_settings_changes WHERE workflow_id=? ORDER BY version DESC LIMIT 1", (role,)).fetchone()
        if not row or json.loads(row[0])["after"]["enabled"]:
            raise ValueError("PURGE_REQUIRES_DISABLED_ROLES")
    for row in db.execute("SELECT owner_pid,child_pid FROM personal_reader_claim"):
        if alive(row[0]) or alive(row[1]):
            raise ValueError("PURGE_READER_STILL_OWNED")
    for row in db.execute("SELECT payload FROM personal_agent_runs WHERE role='tutor' AND status IN ('running','retrying','uncertain')"):
        run = json.loads(row[0])
        if alive(run.get("childPid")) or run.get("status") == "running" and alive(run.get("ownerPid")):
            raise ValueError("PURGE_TUTOR_STILL_OWNED")


def purge_store(path, plan, excluded, live=False):
    with closing(connect(path, True)) as db:
        db.execute("PRAGMA secure_delete=ON")
        db.execute("BEGIN IMMEDIATE")
        try:
            names = tables(db)
            if live:
                quiescent(db)
            counts = {}
            def delete(table, condition="1", params=()):
                if table in names:
                    counts[table] = db.execute("DELETE FROM " + table + " WHERE " + condition, params).rowcount
            temp_sources(db, "purged_sessions", excluded)
            if plan["kind"] == "source":
                temp_ids(db, "purged_batches", plan["batchIds"])
                delete("batch_records", "batch_id IN (SELECT id FROM purged_batches)")
                delete("export_journal", "batch_id IN (SELECT id FROM purged_batches)")
                delete("batches", "id IN (SELECT id FROM purged_batches)")
                delete("occurrences", "EXISTS(SELECT 1 FROM purged_sessions x WHERE x.id=occurrences.session_id AND x.provider=occurrences.agent)")
                delete("files", "EXISTS(SELECT 1 FROM purged_sessions x WHERE x.id=files.session_id AND x.provider=files.agent)")
                if "automatic_sessions" in names:
                    db.executemany("INSERT INTO automatic_sessions VALUES(?,?,?,?) ON CONFLICT(agent,session_id) DO UPDATE SET origin=CASE WHEN origin IN ('agora','managed_role') THEN origin ELSE 'automation' END",
                                   [(provider, sid, "automation", datetime.now(timezone.utc).isoformat()) for provider, sid in excluded])
            else:
                temp_ids(db, "purged_batches", [b["id"] for b in plan["batches"]])
                temp_ids(db, "purged_events", [e["id"] for e in plan["events"]])
                temp_ids(db, "purged_runs", [r["id"] for r in plan["runs"]])
                temp_ids(db, "purged_natives", plan["nativeIds"])
                temp_ids(db, "purged_questions", plan["questionIds"])
                temp_ids(db, "purged_extractions", plan["extractionIds"])
                # Keep only numerical usage accounting; deleting it would make
                # already transmitted calls disappear from the daily budget.
                if "reader_invocations" in names:
                    for row in db.execute("SELECT id,payload FROM reader_invocations WHERE batch_id IN (SELECT id FROM purged_batches)").fetchall():
                        value = json.loads(row["payload"])
                        clean = {k: value[k] for k in ("usage", "startedAt", "finishedAt", "settingsVersion") if k in value}
                        clean.update({"purged": True, "ownerPid": 0})
                        db.execute("UPDATE reader_invocations SET payload=? WHERE id=?", (json.dumps(clean), row["id"]))
                    counts["reader_usage_receipts_sanitized"] = len(plan["invocations"])
                delete("personal_reader_batches", "id IN (SELECT id FROM purged_batches)")
                delete("personal_agent_events", "id IN (SELECT id FROM purged_events)")
                if "personal_agent_events" in names:
                    counts["safe_reader_events_requeued"] = db.execute("UPDATE personal_agent_events SET state='queued',run_id=NULL WHERE type='reader-observations' AND run_id IN (SELECT id FROM purged_runs)").rowcount
                    db.execute("UPDATE personal_agent_events SET run_id=NULL WHERE run_id IN (SELECT id FROM purged_runs)")
                delete("personal_agent_runs", "id IN (SELECT id FROM purged_runs)")
                delete("personal_agent_operations", "json_extract(payload,'$.runId') IN (SELECT id FROM purged_runs)")
                delete("managed_input_capabilities", "run_id IN (SELECT id FROM purged_runs)")
                delete("input_revisions", "question_id IN (SELECT id FROM purged_questions)")
                delete("input_answers", "question_id IN (SELECT id FROM purged_questions)")
                delete("input_requests", "id IN (SELECT id FROM purged_questions)")
                if "personal_agent_events" in names:
                    db.execute("DELETE FROM personal_agent_events WHERE json_extract(payload,'$.payload.questionId') IN (SELECT id FROM purged_questions)")
                for name in names:
                    if name.startswith('input_delivery') and 'payload' in {r[1] for r in db.execute('PRAGMA table_info('+name+')')}:
                        delete(name, "EXISTS(SELECT 1 FROM json_tree(payload) j WHERE j.type='text' AND (j.value IN (SELECT id FROM purged_questions) OR j.value IN (SELECT id FROM purged_natives) OR j.value IN (SELECT 'claude:'||id FROM purged_natives)))")
                delete("personal_reader_jobs")
                delete("personal_reader_job_attempts")
                # This incident's calendar extractions have no created entries.
                # Refuse an unseen case rather than deleting a human-owned item.
                if "calendar_extractions" in names and db.execute("SELECT 1 FROM calendar_extractions WHERE id IN (SELECT id FROM purged_extractions) AND json_array_length(json_extract(payload,'$.entries'))>0 LIMIT 1").fetchone():
                    raise ValueError("PURGE_CALENDAR_ITEMS_REQUIRE_REVIEW")
                delete("calendar_extractions", "id IN (SELECT id FROM purged_extractions)")
                if "personal_agents" in names:
                    if "personal_agent_sessions" in names:
                        db.execute("UPDATE personal_agent_sessions SET retired_at=COALESCE(retired_at,?),reason='privacy-purge' WHERE native_id IN (SELECT id FROM purged_natives)", (datetime.now(timezone.utc).isoformat(),))
                    for row in db.execute("SELECT role,native_id,payload FROM personal_agents WHERE native_id IN (SELECT id FROM purged_natives)").fetchall():
                        value = json.loads(row["payload"]);new_id = str(uuid.uuid4());at = datetime.now(timezone.utc).isoformat()
                        value.update(nativeId=new_id, resume=False, contextVersion=1, rotationPending=None)
                        db.execute("UPDATE personal_agents SET native_id=?,payload=? WHERE role=?", (new_id, json.dumps(value), row["role"]))
                        if "personal_agent_sessions" in names:
                            db.execute("UPDATE personal_agent_sessions SET retired_at=?,reason='privacy-purge' WHERE native_id=?", (at, row["native_id"]))
                            db.execute("INSERT INTO personal_agent_sessions VALUES(?,?,?,NULL,?,'privacy-reset')", (new_id, row["role"], at, row["native_id"]))
                        counts["role_sessions_reset"] = counts.get("role_sessions_reset", 0) + 1
            db.commit()
        except BaseException:
            db.rollback()
            raise
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        db.execute("VACUUM")
        db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        return counts


def purge_files(roots, excluded, batch_ids, invocation_ids):
    sessions = {sid for _, sid in excluded}
    removed = 0
    for root in roots:
        if not root.exists():
            continue
        for folder, names, files in os.walk(root, followlinks=False):
            names[:] = [n for n in names if n not in (".git", "node_modules", "dist", "bundles") and not (Path(folder) / n).is_symlink()]
            path = Path(folder)
            if path.parent.name == "runs" and path.name in invocation_ids:
                removed += sum(1 for _ in path.rglob('*') if _.is_file())
                shutil.rmtree(path);names[:] = [];continue
            for name in files:
                file = path / name
                if file.is_symlink() or file.suffix not in (".json", ".jsonl", ".out") or file.stat().st_size > 8_000_000:
                    continue
                # Audit manifests are content-free and intentionally retained.
                if "privacy-audit" in file.parts:
                    continue
                text = file.read_text(errors="replace")
                # Never remove configuration or unrelated app data merely
                # because it mentions a session. Only Reader-owned packets and
                # saved filtered-view/observation outputs are eligible.
                try:
                    value = json.loads(text)
                except ValueError:
                    continue
                reader_owned = isinstance(value,dict) and (
                    str(value.get('schema','')).startswith('master-board.reader-')
                    or isinstance(value.get('observations'),list)
                    or isinstance(value.get('batch'),dict) and isinstance(value['batch'].get('messages'),list))
                if isinstance(value,dict) and value.get('schema')=='master-board.reader-work-policy/1':
                    continue  # Content-free provenance, including the reviewed policy.
                def linked(value, key=''):
                    if isinstance(value,dict):
                        sid=value.get('sessionId',value.get('session_id'));provider=value.get('provider',value.get('agent'))
                        if sid in sessions and (provider is None or (provider,sid) in excluded):return True
                        return any(linked(v,k) for k,v in value.items() if k not in ('sessionId','session_id','text','prompt','reply','content','markdown','note','summary','title'))
                    if isinstance(value,list):return any(linked(v,key) for v in value)
                    if isinstance(value,str):return value in batch_ids
                    return False
                if reader_owned and linked(value):
                    file.unlink();removed += 1
    return removed


def purge_tutor_derivatives(home, plan, data_directory=None):
    native_ids={sid for item in plan['stores'].values() for sid in item.get('nativeIds',[]) if UUID.fullmatch(sid)}
    root=personal_roots(home,data_directory)[0] / 'tutor';native_root=home/'.claude/projects'/re.sub(r'[^a-zA-Z0-9]','-',str(root))
    event_ids={e['id'] for item in plan['stores'].values() for e in item.get('events',[])}
    batch_ids={b['id'] for item in plan['stores'].values() for b in item.get('batches',[])}
    counts={'tutorNativeFiles':0,'tutorNativePrefixesPreserved':0,'tutorJournalFiles':0}
    for sid in native_ids:
        file=native_root/(sid+'.jsonl');directory=native_root/sid
        if file.exists() and not file.is_symlink():
            prefix=[];found=False
            with file.open('rb') as stream:
                for line in stream:
                    text=line.decode('utf8',errors='replace')
                    referenced_batches=set(re.findall(r'[a-f0-9-]{36}:(?:v2:)?\d+',text))
                    if event_ids.intersection(UUID.findall(text)) or batch_ids.intersection(referenced_batches):found=True;break
                    prefix.append(line)
            if found and prefix:
                # Keep unrelated earlier history, never the tainted suffix.
                file.write_bytes(b''.join(prefix));counts['tutorNativePrefixesPreserved']+=1
            else:file.unlink()
            counts['tutorNativeFiles']+=1
        if directory.exists() and not directory.is_symlink():
            counts['tutorNativeFiles']+=sum(1 for p in directory.rglob('*') if p.is_file());shutil.rmtree(directory)
    dates={r['startedAt'][:10] for item in plan['stores'].values() for r in item.get('runs',[]) if isinstance(r.get('startedAt'),str)}
    for day in dates:
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}',day):continue
        file=root/'journal'/(day+'.md')
        if file.exists() and not file.is_symlink():
            # No excerpts survive. Git history is deliberately a separate,
            # explicitly approved operation, never a hidden force-push here.
            text=file.read_text();numbers={b.rsplit(':',1)[-1] for b in batch_ids};matches=[]
            if not batch_ids and '## Purge de confidentialité' in text:continue
            for match in re.finditer(r'(?:v2:|\blot(?:s)?[\s`:#]*)(\d+)\b',text,re.I):
                if match[1] in numbers:matches.append(match.start())
            cut=0
            if matches:
                headings=[m.start() for m in re.finditer(r'^#{1,3} ',text[:min(matches)],re.M)]
                cut=headings[-1] if headings else 0
            file.write_text(text[:cut]+'\n## Purge de confidentialité\n\nPurge : '+plan['id']+'\n\nEntrées dérivées retirées ; seules les entrées antérieures vérifiables sont conservées.\n')
            counts['tutorJournalFiles']+=1
    return counts


def purge_reader_native_derivatives(home, plan):
    ids={v['nativeId'] for item in plan['stores'].values() for v in item.get('invocations',[]) if isinstance(v.get('nativeId'),str) and UUID.fullmatch(v['nativeId'])}
    originals={sid for item in plan['stores'].values() for sid in item.get('sourceSessionIds',[])}
    if ids.intersection(originals):raise ValueError('PURGE_NATIVE_IDENTITY_AMBIGUOUS')
    counts={'readerNativeFiles':0,'readerNativeMetadataRows':0}
    if not ids:return counts
    for directory in ('sessions','archived_sessions'):
        root=home/'.codex'/directory
        if not root.exists():continue
        for folder,names,files in os.walk(root,followlinks=False):
            names[:]=[n for n in names if not (Path(folder)/n).is_symlink()]
            for name in files:
                file=Path(folder)/name
                if name.endswith(('.jsonl','.jsonl.zst')) and not file.is_symlink() and ids.intersection(UUID.findall(name)):
                    file.unlink();counts['readerNativeFiles']+=1
    for directory in (home/'.codex',home/'.codex/sqlite'):
        if not directory.exists():continue
        for path in directory.iterdir():
            if path.is_symlink() or not re.fullmatch(r'(?:state|logs|thread_history)_\d+\.sqlite',path.name):continue
            with closing(connect(path,True)) as db:
                db.execute('PRAGMA secure_delete=ON');db.execute('BEGIN IMMEDIATE');temp_ids(db,'reader_native_ids',ids)
                try:
                    for table in tables(db):
                        if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*',table):continue
                        columns={r[1] for r in db.execute('PRAGMA table_info('+table+')')}
                        keys=[k for k in ('thread_id','session_id','parent_thread_id','child_thread_id') if k in columns]
                        if table=='threads' and 'id' in columns:keys.append('id')
                        if keys:
                            counts['readerNativeMetadataRows']+=db.execute('DELETE FROM '+table+' WHERE '+' OR '.join(k+' IN (SELECT id FROM reader_native_ids)' for k in keys)).rowcount
                    db.commit()
                except BaseException:db.rollback();raise
                db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    return counts


def write_journal(path, value):
    temporary=path.with_suffix('.pending')
    with temporary.open('w') as stream:
        os.chmod(temporary,0o600);json.dump(value,stream,sort_keys=True);stream.write('\n');stream.flush();os.fsync(stream.fileno())
    os.replace(temporary,path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home',type=Path,default=Path.home())
    parser.add_argument('--data',type=Path,required=True)
    parser.add_argument('--root',type=Path,action='append',default=[])
    parser.add_argument('--plan',type=Path,required=True)
    parser.add_argument('--policy',type=Path,help='Fresh content-free work-sessions/2 policy produced by the interactive census')
    parser.add_argument('--seed-audit',type=Path,help='Continue taint closure from an existing content-free purge journal')
    parser.add_argument('--apply',action='store_true')
    args = parser.parse_args();home=args.home.resolve();data=args.data.resolve()
    policy=automation.AutomationPolicy(home,data);policy.refresh();excluded=set(policy.excluded)
    seed_natives=set()
    if args.seed_audit:
        seed=json.loads(args.seed_audit.read_text());seed_natives={n for item in seed['stores'].values() for n in item.get('nativeIds',[])}
    reviewed_policy=None
    if args.policy:
        reviewed_policy=json.loads(args.policy.read_text())
        if reviewed_policy.get('revision')!='work-sessions/2' or reviewed_policy.get('schema')!='master-board.reader-work-policy/1':raise ValueError('PURGE_INVALID_POLICY')
        excluded.update((s['provider'],s['sessionId']) for s in reviewed_policy['sessions'] if s.get('reason')=='automation' and s.get('state')=='excluded')
    roots=list(dict.fromkeys([data,*[p.resolve() for p in args.root]]))
    paths=stores(roots)
    # Discover descendants in every producer copy before any mutation.
    for _ in range(32):
        before=len(excluded)
        for path in paths:
            item=inspect_store(path,excluded)
            if item and item['kind']=='source':excluded.update((s['provider'],s['id']) for s in item['sessionIds'])
        if len(excluded)==before:break
    else:raise ValueError('PURGE_ANCESTRY_UNVERIFIED')
    plan={'id':str(uuid.uuid4()),'at':datetime.now(timezone.utc).isoformat(),'sessionIds':[{'provider':p,'id':s} for p,s in sorted(excluded)],'stores':{},'completed':False}
    mapping={}
    for path in paths:
        item=inspect_store(path,excluded,seed_natives)
        if item and (item.get('batchIds') or item.get('batches') or item.get('extractionIds') or item.get('runs')):
            key=hashlib.sha256(str(path).encode()).hexdigest();mapping[key]=path;plan['stores'][key]=item
    if args.plan.exists():
        prior=json.loads(args.plan.read_text())
        if args.apply:
            # Exact reviewed identities are the mutation scope. A new origin
            # discovered later requires another plan, not a wider silent purge.
            plan=prior;mapping={hashlib.sha256(str(p).encode()).hexdigest():p for p in paths}
            excluded={(s['provider'],s['id']) for s in plan['sessionIds']}
    else:
        args.plan.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        write_journal(args.plan,plan)
    if args.apply and not plan['completed']:
        live=data/'board.sqlite'
        with closing(connect(live)) as db:quiescent(db)
        for key,item in plan['stores'].items():
            if key not in mapping:raise ValueError('PURGE_STORE_MISSING')
            item['removed']=purge_store(mapping[key],item,excluded,mapping[key]==live)
            write_journal(args.plan,plan)
        batches={b['id'] for item in plan['stores'].values() for b in item.get('batches',[])}
        invocations={v['id'] for item in plan['stores'].values() for v in item.get('invocations',[])}
        plan['removedFiles']=purge_files(roots,excluded,batches,invocations)
        plan['removedTutorDerivatives']=purge_tutor_derivatives(home,plan,data)
        plan['removedReaderNativeDerivatives']=purge_reader_native_derivatives(home,plan)
        if reviewed_policy:
            # The installed old reader rejects this revision; the new reader
            # requires it. Neither can fall back to the old permissive policy.
            write_journal(data/'personal-reader/work-policy.json',reviewed_policy)
        plan['gitHistoryPurged']=False
        plan['externalRecallPossible']=False
        plan['completed']=True
        write_journal(args.plan,plan)
    board=[s for s in plan['stores'].values() if s['kind']=='board']
    print(json.dumps({'id':plan['id'],'completed':plan['completed'],'stores':len(plan['stores']),
      'sessions':len(plan['sessionIds']),'uniqueBatches':len({b['id'] for s in board for b in s['batches']}),
      'batchCopies':sum(len(s['batches']) for s in board),'observations':sum(b['observations'] or 0 for s in board for b in s['batches']),
      'removedFiles':plan.get('removedFiles',0)}))


if __name__=='__main__':
    try:main()
    except Exception as error:
        code=str(error) if isinstance(error,ValueError) and str(error).startswith('PURGE_') else type(error).__name__
        print(json.dumps({'error':code}));raise SystemExit(2)
