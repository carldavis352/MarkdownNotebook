import { createWriteStream, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configPath, loadConfig, stateDir } from './config.js';
import { readEntries } from './notebooks/registry.js';
import { checkFilter, checkFormat, writeExport, type ExportFilter, type ExportFormat, type ExportSink } from './notes/export.js';

/**
 * `npm run export`: a notebook's notes as one document for an AI tool, written to a file or
 * printed. See notes/export.ts for what is in it (never the private folder).
 *
 * By default it only reads the notes and writes text on this computer: nothing is sent anywhere.
 * `--send` posts the document to a chat endpoint that speaks the OpenAI chat API, by default
 * LM Studio's local server on this computer. Another address is used only when it is given after
 * `--send`, and it is printed before anything is sent.
 */

export const LM_STUDIO = 'http://127.0.0.1:1234/v1/chat/completions';
/** The most that is ever sent to a model in one request. */
export const MAX_SEND_BYTES = 16 * 1024 * 1024;

const USAGE = `Usage: npm run export -- [options]

  --from YYYY-MM-DD   only notes dated on or after this day
  --to YYYY-MM-DD     only notes dated on or before this day
  --tag TAG           only notes with this tag
  --folder PATH       only notes in this folder
  --format md|json    md (the default) or json
  --notebook ID       another notebook than config.json's (its id, as in the app's address)
  --out FILE          write to this file instead of printing
  --send [URL]        send it to a model and print the answer. Default: LM Studio on this
                      computer (${LM_STUDIO})
  --model NAME        the model to ask (with --send; default: the one loaded)
  --prompt TEXT       what to ask about the notes (with --send)

Notes in the private folder are never exported. Nothing is sent anywhere without --send.`;

export interface ExportArgs {
  filter: ExportFilter;
  format: ExportFormat;
  notebook: string | null;
  out: string | null;
  /** The address to send to, or null: nothing is sent. */
  send: string | null;
  /** Whether the address was given (not the default). */
  sendGiven: boolean;
  model: string;
  prompt: string;
  help: boolean;
}

export class UsageError extends Error {}

/** The command line, checked. Unknown options and missing values are refused. */
export function parseArgs(argv: string[]): ExportArgs {
  const raw: Record<string, string> = {};
  const args: ExportArgs = {
    filter: {},
    format: 'md',
    notebook: null,
    out: null,
    send: null,
    sendGiven: false,
    model: 'local-model',
    prompt: 'Summarise the main themes, open questions and things to follow up in these notes.',
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = (): string => {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${arg} needs a value.`);
      i++;
      return v;
    };
    switch (arg) {
      case '--from':
      case '--to':
      case '--tag':
      case '--folder':
      case '--format':
        raw[arg.slice(2)] = value();
        break;
      case '--notebook':
        args.notebook = value();
        break;
      case '--out':
        args.out = value();
        break;
      case '--model':
        args.model = value();
        break;
      case '--prompt':
        args.prompt = value();
        break;
      case '--send': {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          i++;
          args.send = checkUrl(next);
          args.sendGiven = true;
        } else args.send = LM_STUDIO;
        break;
      }
      case '--help':
      case '-h':
        args.help = true;
        break;
      default:
        throw new UsageError(`Unknown option: ${arg}`);
    }
  }
  try {
    args.filter = checkFilter(raw);
    args.format = checkFormat(raw['format']);
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  if (args.send && args.out) throw new UsageError('Use --send or --out, not both.');
  return args;
}

function checkUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new UsageError(`--send needs an http or https address, not "${text}".`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UsageError('--send needs an http or https address.');
  if (url.username || url.password) throw new UsageError('Put no user name or password in the --send address.');
  return url.toString();
}

/** The notes folder of config.json's notebook, or of another one by its id. */
function notebookRoot(notebook: string | null): { root: string; attachments: string } {
  const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const config = loadConfig(configPath(appDir));
  if (!notebook || notebook === 'default') {
    if (!config.notesRoot) throw new UsageError('No notes folder is set: put "notesRoot" in config.json.');
    return { root: config.notesRoot, attachments: config.attachmentsDir };
  }
  const entry = readEntries(stateDir()).find((e) => e.id === notebook);
  if (!entry?.root) throw new UsageError(`There is no notebook "${notebook}".`);
  return { root: entry.root, attachments: entry.attachmentsDir ?? config.attachmentsDir };
}

/** Send the document to a chat endpoint; resolves with the model's answer. */
export async function sendToModel(url: string, model: string, prompt: string, document: string, fetcher: typeof fetch = fetch): Promise<string> {
  const res = await fetcher(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: false, messages: [{ role: 'system', content: prompt }, { role: 'user', content: document }] }),
    redirect: 'error',
    signal: AbortSignal.timeout(30 * 60_000),
  });
  if (!res.ok) throw new Error(`The model's server answered ${res.status} ${res.statusText}.`);
  const data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
  const answer = data.choices?.[0]?.message?.content;
  return typeof answer === 'string' ? answer : '';
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const { root, attachments } = notebookRoot(args.notebook);
  if (!existsSync(root)) throw new UsageError('The notes folder is not there.');

  if (args.send) {
    // Kept in memory to send it in one request, so it is capped.
    let document = '';
    const sink: ExportSink = { write: (t) => void (document += t) };
    const summary = await writeExport(root, [attachments], args.filter, 'md', sink, { maxBytes: MAX_SEND_BYTES });
    if (summary.truncated) throw new UsageError(`That is more than ${MAX_SEND_BYTES / 1024 / 1024} MB of notes to send. Narrow it with --from, --to, --tag or --folder.`);
    if (!summary.notes) throw new UsageError('No notes match; nothing was sent.');
    console.error(`Sending ${summary.notes} note${summary.notes === 1 ? '' : 's'} (${summary.bytes} bytes) to ${args.send}${args.sendGiven ? '' : ' (LM Studio on this computer)'}`);
    process.stdout.write(`${await sendToModel(args.send, args.model, args.prompt, document)}\n`);
    return;
  }

  const stream = args.out ? createWriteStream(resolve(process.env['INIT_CWD'] ?? process.cwd(), args.out), { flags: 'w' }) : process.stdout;
  const sink: ExportSink = {
    write: (t) => (stream.write(t) ? undefined : new Promise<void>((r) => stream.once('drain', () => r()))),
  };
  const summary = await writeExport(root, [attachments], args.filter, args.format, sink);
  if (args.out) await new Promise<void>((r, j) => (stream as ReturnType<typeof createWriteStream>).end((err?: Error | null) => (err ? j(err) : r())));
  console.error(`Exported ${summary.notes} note${summary.notes === 1 ? '' : 's'} (${summary.bytes} bytes)${summary.truncated ? ', stopped at the size limit' : ''}${args.out ? ` to ${args.out}` : ''}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err instanceof UsageError ? `${err.message}\n\n${USAGE}` : `Export failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
