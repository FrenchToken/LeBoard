import { tutorGit, TutorGitError } from '../server/tutor-git';
try{
  const [flag,root,...args]=process.argv.slice(2);
  if(flag!=='--root'||!root)throw new TutorGitError('TUTOR_GIT_ROOT_REQUIRED');
  console.log(JSON.stringify(tutorGit(root,args)));
}catch(error){console.error(error instanceof TutorGitError?error.code:'TUTOR_GIT_FAILED');process.exitCode=1;}
