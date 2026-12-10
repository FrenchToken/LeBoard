/** The prompt the recording sends: two shell commands with text between them; the second fails. */
export declare const RECORD_PROMPT: string;
/** `approval-required` unless the command line has `--full-access`. */
export declare function runtimeModeFrom(argv: readonly string[]): 'approval-required' | 'full-access';
/** Why `--out` cannot be written (it exists, or its folder is missing or read-only), or null. */
export declare function outPathProblem(outPath: string): string | null;
type Secret = [string | undefined, string] | [string | undefined, string, 'word'];
/** Replaces each secret (anywhere) or each `'word'` entry (whole word only) with its placeholder, longest first. */
export declare function redactor(secrets: Secret[]): (text: string) => string;
/** The scratch and home paths (with their realpath form), the host name and the user name, with placeholders. */
export declare function personalSecrets(root: string): Secret[];
