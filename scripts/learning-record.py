#!/usr/bin/env python3
"""Import one explicitly accepted artifact review into the existing learning journal.
No curriculum/level changes. A natural-break action uses this importer, not a timer per answer.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import uuid
from datetime import datetime, timezone

def main():
    root=Path(sys.argv[1]).expanduser().resolve(strict=True)
    packet=json.load(sys.stdin)
    a,r,q=packet['attempt'],packet['review'],packet['question']
    if q['purpose']!='practice' or r['status']!='completed' or r['result'] not in ('pass','partial','fail'):
        raise ValueError('An assessed practice attempt is required')
    if r['attemptId']!=a['id'] or a['assistance'] not in ('none','docs','hint','solution','unknown'):
        raise ValueError('Invalid attempt linkage')
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}',packet['artifactId']):raise ValueError('Invalid artifact')
    if not re.fullmatch(r'[0-9a-f-]{36}',a['id']):raise ValueError('Invalid attempt')
    datetime.fromisoformat(a['createdAt'].replace('Z','+00:00'))
    evidence_id='board-'+a['id']
    # Avoid a broad skill mapping that would make two unrelated tasks look like retention.
    item=q.get('capabilityId') or 'question:'+packet['artifactId']+'.'+q['id']
    if not re.fullmatch(r'(concept|question):[a-zA-Z0-9._:-]{1,200}',item):
        item='question:'+packet['artifactId']+'.'+q['id']
    stable={'artifact':packet['artifactId'],'revision':a['revision'],'question':q,'attempt':{k:a[k] for k in ('id','text','assistance','createdAt','taskId')},'review':r}
    if 'responseRoute' in a:stable['response_route']=a['responseRoute']
    op_hash=hashlib.sha256(json.dumps(stable,sort_keys=True).encode()).hexdigest()
    coach=root/'coach';coach.mkdir(exist_ok=True)
    if coach.is_symlink():raise ValueError('Unsafe lock path')
    lock_path=coach/'.request.lock'
    if lock_path.is_symlink():raise ValueError('Unsafe lock path')
    fd=os.open(lock_path,os.O_CREAT|os.O_RDWR|getattr(os,'O_NOFOLLOW',0),0o600)
    with os.fdopen(fd,'a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        directory=root/'sessions'/'board';directory.mkdir(parents=True,exist_ok=True)
        if directory.resolve()!=directory or not directory.resolve().is_relative_to(root):raise ValueError('Unsafe proof directory')
        path=directory/(evidence_id+'.md');proof=str(path.relative_to(root))+'#'+evidence_id
        if path.is_symlink():raise ValueError('Unsafe proof path')
        if path.exists():
            existing=path.read_text()
            if f'<!-- operation:{op_hash} -->' not in existing:raise ValueError('Conflicting evidence import')
            receipt=json.loads(existing.split('<!-- receipt:',1)[1].split(' -->',1)[0])
        else:
            receipt={'evidenceId':evidence_id,'proof':proof,'at':datetime.now(timezone.utc).isoformat(),'reviewId':r['id']}
            evidence={'v':1,'id':evidence_id,'at':a['createdAt'],'item':item,'kind':'work','task':a['taskId'],
              'assistance':a['assistance'],'confidence_before':None,'result':r['result'],'scores':None,
              'rubric':'artifact:'+a['revision'],'grader':r['provider'],'proof':proof,'titre':q['title'],
              'artifact_id':packet['artifactId'],'question_id':q['id'],'review_id':r['id'],'review_basis':r['basis']}
            route=a.get('responseRoute') or {}
            evidence['activity_context']=route.get('context','unspecified')
            evidence['response_recipient']=route.get('recipient','unspecified')
            evidence['response_author']=route.get('target')
            # Quote user/source material without letting fences create a second evidence block.
            quoted=lambda s:'\n'.join('> '+line for line in str(s).splitlines())
            content=f'# {packet["artifactTitle"]}\n\n<!-- operation:{op_hash} -->\n<!-- receipt:{json.dumps(receipt)} -->\n\n'
            content+=f'<a id="{evidence_id}"></a>\n\n## Question\n\n'+quoted(q['prompt'])+'\n\n## Human attempt\n\n'+quoted(a['text'])
            content+='\n\n## Review\n\n'+quoted(r['feedback'])+'\n\nBasis: '+quoted(r['basis'])+'\n\n'
            content+='```evidence\n'+json.dumps(evidence,ensure_ascii=False)+'\n```\n'
            tmp=path.with_suffix('.'+str(uuid.uuid4())+'.pending')
            fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|getattr(os,'O_NOFOLLOW',0),0o600)
            with os.fdopen(fd,'w') as output:output.write(content);output.flush();os.fsync(output.fileno())
            os.replace(tmp,path)
            directory_fd=os.open(directory,os.O_RDONLY)
            try:os.fsync(directory_fd)
            finally:os.close(directory_fd)
        # Readback validates the durable receipt before Board reports success.
        if evidence_id not in path.read_text():raise ValueError('Proof readback failed')
        print(json.dumps(receipt))

if __name__=='__main__':
    try:main()
    except Exception as error:
        print(type(error).__name__+': '+str(error),file=sys.stderr);sys.exit(1)
