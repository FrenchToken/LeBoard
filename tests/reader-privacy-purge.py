import contextlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import uuid

spec=importlib.util.spec_from_file_location('purge','scripts/reader-privacy-purge.py')
purge=importlib.util.module_from_spec(spec);spec.loader.exec_module(purge)


class PurgeTests(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory(prefix='reader-private-fixture-')
        self.home=Path(self.temporary.name);self.data=self.home/'data';self.data.mkdir()
        self.path=self.data/'board.sqlite';self.bad=str(uuid.uuid4());self.good=str(uuid.uuid4());self.actor=str(uuid.uuid4());self.model=str(uuid.uuid4())
        self.producer=str(uuid.uuid4());self.badbatch=self.producer+':v2:18';self.goodbatch=self.producer+':v2:181'
        self.invocation=str(uuid.uuid4());self.run=str(uuid.uuid4());self.safe_run=str(uuid.uuid4())
        with contextlib.closing(sqlite3.connect(self.path)) as d:
            d.executescript('''CREATE TABLE workflow_settings_changes(workflow_id,version,payload);
              CREATE TABLE personal_reader_claim(owner_pid,child_pid);
              CREATE TABLE personal_reader_batches(id PRIMARY KEY,state,payload);
              CREATE TABLE reader_invocations(id PRIMARY KEY,batch_id,status,payload);
              CREATE TABLE personal_agent_events(id PRIMARY KEY,role,type,run_id,state,payload);
              CREATE TABLE personal_agent_runs(id PRIMARY KEY,role,status,payload);
              CREATE TABLE personal_agents(role PRIMARY KEY,native_id,payload);
              CREATE TABLE personal_agent_sessions(native_id PRIMARY KEY,role,created_at,retired_at,previous_native_id,reason);
              CREATE TABLE personal_reader_jobs(id PRIMARY KEY,payload);
              CREATE TABLE personal_reader_job_attempts(id PRIMARY KEY,payload);
              CREATE TABLE input_requests(id PRIMARY KEY,owner,payload);
              CREATE TABLE input_revisions(question_id,payload);
              CREATE TABLE input_answers(question_id,payload);
              CREATE TABLE calendar_extractions(id PRIMARY KEY,provider,session_id,payload);''')
            for role in ('reader','tutor'):d.execute('INSERT INTO workflow_settings_changes VALUES(?,1,?)',(role,json.dumps({'after':{'enabled':False}})))
            for bid,sid,run,text in [(self.badbatch,self.bad,self.run,'PRIVATE_CANARY'),(self.goodbatch,self.good,self.safe_run,'A valid work message mentioning '+self.bad)]:
                batch={'batchId':bid,'messages':[{'provider':'codex','sessionId':sid,'text':text}]}
                d.execute('INSERT INTO personal_reader_batches VALUES(?,?,?)',(bid,'delivered',json.dumps({'batch':batch,'observations':[{'text':text}]})))
                d.execute('INSERT INTO personal_agent_events VALUES(?,?,?,?,?,?)',('event:'+bid,'tutor','reader-observations',run,'completed',json.dumps({'payload':{'batchId':bid,'observations':[text]}})))
                d.execute('INSERT INTO personal_agent_runs VALUES(?,?,?,?)',(run,'tutor','completed',json.dumps({'nativeId':self.actor,'startedAt':'2026-10-26T10:00:00Z','reply':text})))
            d.execute('INSERT INTO reader_invocations VALUES(?,?,?,?)',(self.invocation,self.badbatch,'completed',json.dumps({'nativeSessionId':self.model,'usage':{'inputTokens':17,'outputTokens':3,'totalTokens':20},'ownerPid':0,'private':'PRIVATE_CANARY'})))
            d.execute('INSERT INTO personal_agents VALUES(?,?,?)',('tutor',self.actor,json.dumps({'nativeId':self.actor,'resume':True})))
            d.execute('INSERT INTO personal_agent_sessions VALUES(?,?,?,NULL,NULL,NULL)',(self.actor,'tutor','2026-10-26T09:00:00Z'))
            d.execute('INSERT INTO personal_reader_jobs VALUES(?,?)',('day','PRIVATE_CANARY'));d.execute('INSERT INTO personal_reader_job_attempts VALUES(?,?)',('attempt','PRIVATE_CANARY'))
            d.execute('INSERT INTO input_requests VALUES(?,?,?)',('question','claude:'+self.actor,json.dumps({'asker':{'runId':self.run},'text':'PRIVATE_CANARY'})))
            d.execute('INSERT INTO input_revisions VALUES(?,?)',('question','PRIVATE_CANARY'));d.execute('INSERT INTO input_answers VALUES(?,?)',('question','PRIVATE_CANARY'))
            d.execute('INSERT INTO calendar_extractions VALUES(?,?,?,?)',('extraction','codex',self.bad,json.dumps({'entries':[]})))
            d.commit()
        self.excluded={('codex',self.bad)}
        self.plan=purge.inspect_store(self.path,self.excluded)

    def tearDown(self):self.temporary.cleanup()

    def test_purge_removes_transitive_derivatives_and_keeps_safe_work_and_usage_counts(self):
        result=purge.purge_store(self.path,self.plan,self.excluded,True)
        self.assertEqual(result['personal_reader_batches'],1);self.assertEqual(result['safe_reader_events_requeued'],1)
        with contextlib.closing(sqlite3.connect(self.path)) as d:
            self.assertEqual(d.execute('SELECT id FROM personal_reader_batches').fetchall(),[(self.goodbatch,)])
            self.assertEqual(d.execute('SELECT state,run_id FROM personal_agent_events').fetchall(),[('queued',None)])
            self.assertEqual(d.execute('SELECT count(*) FROM personal_agent_runs').fetchone()[0],0)
            self.assertEqual(d.execute('SELECT count(*) FROM input_requests').fetchone()[0],0)
            value=json.loads(d.execute('SELECT payload FROM reader_invocations').fetchone()[0]);self.assertEqual(value['usage']['totalTokens'],20);self.assertNotIn('nativeSessionId',value)
            self.assertNotEqual(d.execute('SELECT native_id FROM personal_agents').fetchone()[0],self.actor)
        self.assertNotIn(b'PRIVATE_CANARY',self.path.read_bytes())
        again=purge.purge_store(self.path,self.plan,self.excluded,True);self.assertEqual(again['personal_reader_batches'],0);self.assertEqual(again.get('role_sessions_reset',0),0)

    def test_mutation_is_refused_while_reader_is_enabled(self):
        with contextlib.closing(sqlite3.connect(self.path)) as d:
            d.execute("UPDATE workflow_settings_changes SET payload=? WHERE workflow_id='reader'",(json.dumps({'after':{'enabled':True}}),));d.commit()
        with self.assertRaisesRegex(ValueError,'PURGE_REQUIRES_DISABLED_ROLES'):purge.purge_store(self.path,self.plan,self.excluded,True)
        with contextlib.closing(sqlite3.connect(self.path)) as d:self.assertEqual(d.execute('SELECT count(*) FROM personal_reader_batches').fetchone()[0],2)

    def test_file_purge_never_deletes_config_or_a_similar_batch_id_or_text_mention(self):
        directory=self.data/'personal-reader/exports/v2';directory.mkdir(parents=True)
        bad=directory/'bad.json';safe=directory/'safe.json';config=self.data/'config.json'
        bad.write_text(json.dumps({'schema':'master-board.reader-batch/2','batch':{'batchId':self.badbatch,'messages':[{'sessionId':self.bad,'text':'PRIVATE_CANARY'}]}}))
        safe.write_text(json.dumps({'schema':'master-board.reader-batch/2','batch':{'batchId':self.goodbatch,'messages':[{'sessionId':self.good,'text':'Discuss '+self.badbatch+' and '+self.bad}]}}))
        config.write_text(json.dumps({'trackedSessions':[self.bad]}))
        run=self.data/'personal-reader/runs'/self.invocation;run.mkdir(parents=True);(run/'answer.json').write_text('PRIVATE_CANARY without a source ID')
        purge.purge_files([self.data],self.excluded,{self.badbatch},{self.invocation})
        self.assertFalse(bad.exists());self.assertFalse(run.exists());self.assertTrue(safe.exists());self.assertTrue(config.exists())

    def test_only_owned_native_derivatives_are_removed_and_journal_is_redacted(self):
        role=self.home/'Regie/learning/tutor';journal=role/'journal/2026-10-26.md';journal.parent.mkdir(parents=True);journal.write_text('PRIVATE_CANARY')
        native=self.home/'.claude/projects'/re.sub(r'[^a-zA-Z0-9]','-',str(role));native.mkdir(parents=True);(native/(self.actor+'.jsonl')).write_text('PRIVATE_CANARY')
        codex=self.home/'.codex/sessions';codex.mkdir(parents=True);original=codex/(self.bad+'.jsonl');original.write_text('Original private source, preserved');derived=codex/(self.model+'.jsonl');derived.write_text('PRIVATE_CANARY')
        plan={'id':str(uuid.uuid4()),'stores':{'fixture':self.plan}}
        purge.purge_tutor_derivatives(self.home,plan);purge.purge_reader_native_derivatives(self.home,plan)
        self.assertTrue(original.exists());self.assertFalse(derived.exists());self.assertFalse((native/(self.actor+'.jsonl')).exists());self.assertNotIn('PRIVATE_CANARY',journal.read_text())

    def test_handoff_descendants_are_purged_but_the_clean_reset_is_a_boundary(self):
        child=str(uuid.uuid4());clean=str(uuid.uuid4());child_run=str(uuid.uuid4())
        with contextlib.closing(sqlite3.connect(self.path)) as d:
            d.execute('INSERT INTO personal_agent_sessions VALUES(?,?,?,NULL,?,?)',(child,'tutor','2026-10-26T12:00:00Z',self.actor,'context-limit'))
            d.execute('INSERT INTO personal_agent_sessions VALUES(?,?,?,NULL,?,?)',(clean,'tutor','2026-10-26T13:00:00Z',child,'privacy-reset'))
            d.execute('INSERT INTO personal_agent_runs VALUES(?,?,?,?)',(child_run,'tutor','completed',json.dumps({'nativeId':child,'startedAt':'2026-10-26T12:00:00Z','reply':'PRIVATE_CANARY inherited through journal'})))
            d.commit()
        planned=purge.inspect_store(self.path,self.excluded)
        self.assertIn(child,planned['nativeIds']);self.assertNotIn(clean,planned['nativeIds']);self.assertIn(child_run,[r['id'] for r in planned['runs']])
        purge.purge_store(self.path,planned,self.excluded,True)
        with contextlib.closing(sqlite3.connect(self.path)) as d:self.assertEqual(d.execute('SELECT count(*) FROM personal_agent_runs').fetchone()[0],0)

    def test_equal_ids_from_different_providers_are_not_the_same_source(self):
        with contextlib.closing(sqlite3.connect(self.path)) as d:
            d.execute('INSERT INTO personal_reader_batches VALUES(?,?,?)',('another-provider','exported',json.dumps({'batch':{'batchId':'another-provider','messages':[{'provider':'claude','sessionId':self.bad,'text':'Unrelated interactive source'}]},'observations':None})));d.commit()
        plan=purge.inspect_store(self.path,self.excluded);purge.purge_store(self.path,plan,self.excluded,True)
        with contextlib.closing(sqlite3.connect(self.path)) as d:self.assertIsNotNone(d.execute("SELECT 1 FROM personal_reader_batches WHERE id='another-provider'").fetchone())

    def test_cli_data_selects_private_exclusions_and_tutor_roots_from_an_installed_app(self):
        home=self.home.resolve();learning=home/'selected-learning';memory=home/'selected-memory'
        memory.mkdir()
        (self.data/'config.json').write_text(json.dumps({'personal':{'learningRoot':str(learning),'memoryRoot':str(memory)}}))
        (memory/'reader-session-exclusions.json').write_text(json.dumps({'schema':'master-board.reader-exclusions/1','sessions':[
            {'provider':'codex','sessionId':self.bad,'reason':'private'}]}))
        app=home/'installed-app';app.mkdir()
        journal=learning/'tutor/journal/2026-10-26.md';journal.parent.mkdir(parents=True);journal.write_text('PRIVATE_CANARY')
        native=home/'.claude/projects'/re.sub(r'[^a-zA-Z0-9]','-',str(learning/'tutor'))
        native.mkdir(parents=True);transcript=native/(self.actor+'.jsonl');transcript.write_text('PRIVATE_CANARY')
        env={**os.environ,'HOME':str(home),'PYTHONDONTWRITEBYTECODE':'1'}
        env.pop('MASTER_BOARD_DATA_DIR',None)
        script=Path('scripts/reader-privacy-purge.py').resolve();plan=home/'audit.json'
        command=[sys.executable,str(script),'--home',str(home),'--data',str(self.data),'--plan',str(plan)]
        result=subprocess.run(command,cwd=app,env=env,capture_output=True,text=True)
        self.assertEqual(result.returncode,0,result.stdout+result.stderr)
        summary=json.loads(result.stdout)
        self.assertEqual((summary['sessions'],summary['uniqueBatches']),(1,1))
        self.assertEqual(json.loads(plan.read_text())['sessionIds'],[{'provider':'codex','id':self.bad}])
        with contextlib.closing(sqlite3.connect(self.path)) as d:self.assertEqual(d.execute('SELECT count(*) FROM personal_reader_batches').fetchone()[0],2)
        applied=subprocess.run([*command,'--apply'],cwd=app,env=env,capture_output=True,text=True)
        self.assertEqual(applied.returncode,0,applied.stdout+applied.stderr)
        self.assertTrue(json.loads(applied.stdout)['completed'])
        self.assertFalse(transcript.exists());self.assertNotIn('PRIVATE_CANARY',journal.read_text())
        with contextlib.closing(sqlite3.connect(self.path)) as d:self.assertEqual(d.execute('SELECT id FROM personal_reader_batches').fetchall(),[(self.goodbatch,)])

    def test_cli_data_takes_priority_over_environment_and_checkout_pointer(self):
        home=self.home.resolve();memory=home/'selected-memory';memory.mkdir()
        (self.data/'config.json').write_text(json.dumps({'personal':{'memoryRoot':str(memory)}}))
        (memory/'reader-session-exclusions.json').write_text(json.dumps({'schema':'master-board.reader-exclusions/1','sessions':[
            {'provider':'codex','sessionId':self.bad,'reason':'private'}]}))
        wrong=home/'other-data';wrong.mkdir();(wrong/'config.json').write_text('{}')
        app=home/'checkout';(app/'.local').mkdir(parents=True)
        (app/'.local/service-data.json').write_text(json.dumps({'directory':str(wrong)}))
        command=[sys.executable,str(Path('scripts/reader-privacy-purge.py').resolve()),'--home',str(home),'--data',str(self.data)]
        for override in (None,str(wrong)):
            with self.subTest(environment=override):
                env={**os.environ,'HOME':str(home),'PYTHONDONTWRITEBYTECODE':'1'}
                env.pop('MASTER_BOARD_DATA_DIR',None)
                if override:env['MASTER_BOARD_DATA_DIR']=override
                result=subprocess.run([*command,'--plan',str(home/('env-audit.json' if override else 'pointer-audit.json'))],cwd=app,env=env,capture_output=True,text=True)
                self.assertEqual(result.returncode,0,result.stdout+result.stderr)
                summary=json.loads(result.stdout)
                self.assertEqual((summary['sessions'],summary['uniqueBatches']),(1,1))


if __name__=='__main__':unittest.main()
