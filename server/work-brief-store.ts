import { boardTimezone } from '../shared/board-settings';
import type { DatabaseSync } from 'node:sqlite';
import type { TodayJobResult } from '../shared/today';
import type { WorkBriefEdition, WorkBriefSnapshot, WorkBriefWake, WorkBriefPreview, WorkTopic } from '../shared/work-brief';
import { validWorkDate, workAfterCollection, workDate } from './work-brief-source';

type ArchiveMetadata={date:string;sourceDate:string;status:WorkBriefEdition['status'];topics:number;summaryType:string|null};

export class WorkBriefStore {
  private metadataCache:{version:string;rows:ArchiveMetadata[]}|null=null;
  private archiveMetadata():ArchiveMetadata[]{
    const version=JSON.stringify([this.db.prepare('SELECT total_changes() n').get()!.n,this.db.prepare('PRAGMA data_version').get()!.data_version]);
    if(this.metadataCache?.version===version)return this.metadataCache.rows;
    const rows=this.db.prepare(`SELECT date,json_extract(payload,'$.sourceDate') AS sourceDate,
      json_extract(payload,'$.status') AS status,json_array_length(payload,'$.topics') AS topics,
      json_type(payload,'$.summary') AS summaryType FROM work_brief_editions ORDER BY date DESC LIMIT 90`).all() as ArchiveMetadata[];
    this.metadataCache={version,rows};return rows;
  }
  constructor(readonly db:DatabaseSync,private readonly defaultsEnabled=true){
    this.defaultsEnabled ||= Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='work_brief_settings'").get());
    db.exec(`
    CREATE TABLE IF NOT EXISTS work_brief_editions(date TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS work_brief_settings(key TEXT PRIMARY KEY,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS work_brief_reading(date TEXT NOT NULL,topic_id TEXT NOT NULL,read_at TEXT,viewed_at TEXT,PRIMARY KEY(date,topic_id));
    CREATE TABLE IF NOT EXISTS work_brief_processed(session_id TEXT NOT NULL,source_date TEXT NOT NULL,last_message_id TEXT NOT NULL,last_message_at TEXT NOT NULL,message_hash TEXT NOT NULL,edition_date TEXT NOT NULL,processed_at TEXT NOT NULL,PRIMARY KEY(session_id,source_date));
    CREATE TABLE IF NOT EXISTS work_brief_attempts(date TEXT NOT NULL,started_at TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(date,started_at));
  `);
    db.prepare("INSERT OR IGNORE INTO work_brief_settings VALUES('settings',?)").run(JSON.stringify(this.settings()));
  }
  settings():{enabled:boolean;automationId:string|null}{
    const row=this.db.prepare("SELECT payload FROM work_brief_settings WHERE key='settings'").get() as any;
    return row?JSON.parse(row.payload):{enabled:this.defaultsEnabled,automationId:null};
  }
  settingsUpdate(changes:{enabled?:boolean;automationId?:string|null}){
    const next={...this.settings(),...changes};this.db.prepare("INSERT INTO work_brief_settings VALUES('settings',?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload").run(JSON.stringify(next));return next;
  }
  wakeStatus(now=new Date(),demo=false):WorkBriefWake{
    const today=workDate(now),enabled=this.settings().enabled;
    const running=this.archiveMetadata().some(edition=>edition.status==='running');
    return {today,enabled,running,catchUpDue:!demo&&enabled&&workAfterCollection(now)&&!this.db.prepare('SELECT 1 FROM work_brief_editions WHERE date=?').get(today),demo};
  }
  preview(now=new Date(),demo=false):WorkBriefPreview{
    const status=this.wakeStatus(now,demo);
    const row=this.db.prepare(`SELECT date,json_extract(payload,'$.status') AS status,
      json_extract(payload,'$.topics') AS topics,json_extract(payload,'$.priorityTopicIds') AS priority
      FROM work_brief_editions WHERE date=?`).get(status.today) as {date:string;status:WorkBriefEdition['status'];topics:string;priority:string}|undefined;
    if(!row)return {...status,edition:null};
    const topics=JSON.parse(row.topics) as WorkTopic[],priorityTopicIds=JSON.parse(row.priority) as string[],byId=new Map(topics.map(t=>[t.id,t]));
    const first=priorityTopicIds.flatMap(id=>byId.has(id)?[byId.get(id)!]:[]),seen=new Set(first.map(t=>t.id));
    const selected=[...first,...topics.filter(t=>!seen.has(t.id))].filter(t=>Boolean(t.title?.en?.trim()||t.title?.fr?.trim())).slice(0,3);
    return {...status,edition:{date:row.date,status:row.status,topics:selected,priorityTopicIds}};
  }
  get(date:string):WorkBriefEdition|null {if(!validWorkDate(date))throw new Error('WORK_INVALID_DATE');const row=this.db.prepare('SELECT payload FROM work_brief_editions WHERE date=?').get(date) as any;return row?JSON.parse(row.payload):null;}
  contextEdition(id:string):WorkBriefEdition|null {
    const row=this.db.prepare("SELECT payload FROM work_brief_editions WHERE json_extract(payload,'$.id')=?").get(id) as {payload:string}|undefined;
    return row?JSON.parse(row.payload):null;
  }
  save(edition:WorkBriefEdition){this.db.prepare('INSERT INTO work_brief_editions VALUES(?,?) ON CONFLICT(date) DO UPDATE SET payload=excluded.payload').run(edition.date,JSON.stringify(edition));}
  archiveAttempt(edition:WorkBriefEdition){this.db.prepare('INSERT OR IGNORE INTO work_brief_attempts VALUES(?,?,?)').run(edition.date,edition.startedAt,JSON.stringify(edition));}
  failures(date:string):number{return Number((this.db.prepare("SELECT count(*) n FROM work_brief_attempts WHERE date=? AND json_extract(payload,'$.status') IN ('failed','interrupted')").get(date) as any).n)+(['failed','interrupted'].includes(this.get(date)?.status??'')?1:0);}
  pendingDates(today=workDate()):string[]{
    const rows=(this.db.prepare('SELECT payload FROM work_brief_editions WHERE date<=? ORDER BY date').all(today) as any[]).map(r=>JSON.parse(r.payload) as WorkBriefEdition);
    const completed=new Set(rows.filter(e=>['complete','partial'].includes(e.status)&&e.summary).map(e=>e.date));
    const start=rows[0]?.date??today;
    const dates:string[]=[];for(let t=Date.parse(start);t<=Date.parse(today);t+=86400_000){const date=new Date(t).toISOString().slice(0,10);if(!completed.has(date))dates.push(date);}return dates;
  }
  publish(edition:WorkBriefEdition,checkpoints:{sessionId:string;lastMessageId:string;lastMessageAt:string;messageHash:string}[]){
    this.db.exec('BEGIN IMMEDIATE');try{
      this.save(edition);
      for(const c of checkpoints)this.db.prepare('INSERT INTO work_brief_processed VALUES(?,?,?,?,?,?,?) ON CONFLICT(session_id,source_date) DO UPDATE SET last_message_id=excluded.last_message_id,last_message_at=excluded.last_message_at,message_hash=excluded.message_hash,edition_date=excluded.edition_date,processed_at=excluded.processed_at').run(c.sessionId,edition.sourceDate,c.lastMessageId,c.lastMessageAt,c.messageHash,edition.date,edition.finishedAt);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  mark(date:string,topicId:string,input:{read?:boolean;viewed?:boolean;viewedAt?:string},now=new Date().toISOString()){
    const edition=this.get(date);if(!edition?.topics.some(t=>t.id===topicId))return null;
    this.db.exec('BEGIN IMMEDIATE');try{
    const current=this.db.prepare('SELECT read_at,viewed_at FROM work_brief_reading WHERE date=? AND topic_id=?').get(date,topicId) as any;
    const readAt=input.read===undefined?current?.read_at??null:input.read?(current?.read_at??now):null;
    const intentAt=input.viewedAt??now;
    const viewedAt=input.viewed&&(!current?.viewed_at||intentAt>current.viewed_at)?intentAt:current?.viewed_at??null;
    this.db.prepare('INSERT INTO work_brief_reading VALUES(?,?,?,?) ON CONFLICT(date,topic_id) DO UPDATE SET read_at=excluded.read_at,viewed_at=excluded.viewed_at').run(date,topicId,readAt,viewedAt);
    if(input.viewed){
      const saved=this.db.prepare("SELECT payload FROM work_brief_settings WHERE key='bookmark'").get() as any;
      if(!saved||intentAt>=JSON.parse(saved.payload).at)this.db.prepare("INSERT INTO work_brief_settings VALUES('bookmark',?) ON CONFLICT(key) DO UPDATE SET payload=excluded.payload").run(JSON.stringify({date,topicId,at:intentAt}));
    }
    this.db.exec('COMMIT');
    return {topicId,readAt,viewedAt};
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  resultsSince(since:string,through:string):TodayJobResult[]{
    return this.db.prepare(`SELECT json_extract(payload,'$.id') AS id, json_extract(payload,'$.date') AS date,
      json_extract(payload,'$.finishedAt') AS at, json_extract(payload,'$.status') AS status,
      coalesce(json_array_length(payload,'$.topics'),0) AS count
      FROM (SELECT payload FROM work_brief_editions UNION SELECT payload FROM work_brief_attempts)
      WHERE json_extract(payload,'$.finishedAt')>? AND json_extract(payload,'$.finishedAt')<=?
      AND json_extract(payload,'$.status') IN ('complete','partial','failed','interrupted')
      ORDER BY at DESC LIMIT 8`).all(since,through) as unknown as TodayJobResult[];
  }
  snapshot(now=new Date(),date=workDate(now),demo=false):WorkBriefSnapshot{
    // The archive displays four small fields. Do not fetch and parse 90 full editions to obtain them.
    const editions=this.archiveMetadata();
    const today=workDate(now),current=this.db.prepare('SELECT 1 FROM work_brief_editions WHERE date=?').get(today),settings=this.settings();
    const edition=this.get(date),good=editions.find(e=>['complete','partial'].includes(e.status)&&e.summaryType!==null&&e.summaryType!=='null');
    const bookmark=this.db.prepare("SELECT payload FROM work_brief_settings WHERE key='bookmark'").get() as any;
    const reading=(this.db.prepare('SELECT topic_id,read_at,viewed_at FROM work_brief_reading WHERE date=?').all(date) as any[]).map(r=>({topicId:r.topic_id,readAt:r.read_at,viewedAt:r.viewed_at}));
    return {today,now:now.toISOString(),edition,lastGood:good?(good.date===date?edition:this.get(good.date)):null,reading,bookmark:bookmark?JSON.parse(bookmark.payload):null,activityToday:null,activityLoading:false,
      archive:editions.map(e=>({date:e.date,sourceDate:e.sourceDate,status:e.status,topics:e.topics})),enabled:settings.enabled,scheduleAutomationId:settings.automationId,
      collectionTime:'08:00',targetTime:'08:30',timezone:boardTimezone(),running:editions.some(e=>e.status==='running'),demo,
      catchUpDue:!demo&&settings.enabled&&workAfterCollection(now)&&!current};
  }
}
