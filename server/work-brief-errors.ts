/** Keep diagnostics useful without exposing exception messages, paths or source text. */
export function workBriefFailureCode(error:unknown,fallback='WORK_JOB_FAILED'):string {
  if(error instanceof Error&&/^WORK_[A-Z_]+$/.test(error.message))return error.message;
  if(error instanceof Error&&['ROUTINE_BULK_MODEL_REFUSED','ROUTINE_PREPARED_SUMMARY_TOO_LARGE','CLAUDE_PLAN_LIMIT_REACHED'].includes(error.message))return error.message;
  const code=(error as NodeJS.ErrnoException|null)?.code;
  if(code==='EPERM'||code==='EACCES'||code==='EROFS')return 'WORK_STORAGE_PERMISSION_DENIED';
  if(code==='ENOSPC'||code==='EDQUOT')return 'WORK_STORAGE_FULL';
  if(code==='ENOTDIR'||code==='EISDIR'||code==='EEXIST')return 'WORK_STORAGE_UNAVAILABLE';
  return fallback;
}
