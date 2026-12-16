#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { DriveProblem } from '../drive/google.js';
import { VaultHost } from './host.js';
import { MAX_PATH, MAX_QUERY, MAX_WRITE_BYTES, VaultPathError } from './vault.js';

/**
 * Markdown Notebook's MCP server: lets an AI app (Claude Desktop, Claude Code, any MCP client) read
 * and write notes, over stdio. It is a separate program from the app (`markdown-notebook-mcp`),
 * started by the AI app; see docs/mcp-server.md. Where the notes come from, and how it is set up,
 * is in host.ts; what is kept from the AI (the private area, hidden folders), in vault.ts.
 */

/** The release's version, from its package.json (the server's dist folder is two below it). */
function appVersion(): string {
  try {
    const file = resolve(dirname(fileURLToPath(import.meta.url)), '../../../package.json');
    return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: true };

const ok = (text: string): ToolResult => ({ content: [{ type: 'text', text }] });

/** A refusal in words. Anything unexpected is not repeated (it may name a path): it goes to stderr. */
function fail(err: unknown): ToolResult {
  let text: string;
  if (err instanceof VaultPathError || err instanceof DriveProblem) text = err.message;
  else {
    console.error('[markdown-notebook-mcp]', err);
    text = 'Something went wrong in the Markdown Notebook MCP server. Its log (the AI app\'s MCP log) has the details.';
  }
  return { content: [{ type: 'text', text }], isError: true };
}

const run =
  <A>(work: (args: A) => Promise<string>) =>
  async (args: A): Promise<ToolResult> => {
    try {
      return ok(await work(args));
    } catch (err) {
      return fail(err);
    }
  };

const path = (what: string) => z.string().max(MAX_PATH).describe(what);
const content = (what: string) => z.string().max(MAX_WRITE_BYTES).describe(what);

export function createMcpServer(host: VaultHost, version = appVersion()): McpServer {
  const server = new McpServer({ name: 'markdown-notebook', version });

  server.registerTool(
    'vault_status',
    {
      title: 'Notebook status',
      description: 'Whether the notebook can be reached, and if not, exactly what is missing and who can fix it. Call this first when anything else fails.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    run(async () => {
      const state = host.state();
      if (!state.ready) return `NOT READY.\n\n${state.reason}${state.awaitingRedirect ? '\n\nA sign-in has been started and is waiting for the address the browser ended on.' : ''}`;
      const reading = state.readScope
        ? ` Reading is limited to: ${state.readScope.join(', ') || 'no folders'}, and notes at the top of the notebook; nothing else is listed or searched.`
        : '';
      const writing =
        (state.writeScope ? ` Writing is limited to: ${state.writeScope.join(', ') || 'nowhere'}. Everything else can only be read.` : '') +
        reading +
        (state.access ? " These are the notebook's own AI access rules, set by its owner in Markdown Notebook." : '');
      if (state.mode === 'local') {
        const how = state.throughApp ? ' Changes go through Markdown Notebook when it is running, so it saves a version of each.' : '';
        return `Ready. Serving the notebook "${state.served}" on this computer.${writing}${how} The private folder is never shown.`;
      }
      const account = (await host.whoami()) ?? 'an unknown account';
      const reach = state.scope === 'full' ? 'the whole Drive' : 'only the folders and files Markdown Notebook made';
      return `Ready. Signed in to Google Drive as ${account} (this server can reach ${reach}), serving the folder "${state.served}".${writing || ' Writing is allowed wherever Google allows it for this account.'} The private folder is never shown.`;
    }),
  );

  server.registerTool(
    'drive_login_start',
    {
      title: 'Start Google sign-in',
      description:
        'Get a link for a PERSON to open and allow access with. You cannot do this yourself: it needs a browser and a person choosing a Google account. ' +
        'Give them the link, tell them the page it ends on will fail to load (expected: Google sends it to 127.0.0.1 and nothing listens there), ' +
        'and ask them to copy the whole address bar back to you. Then call drive_login_finish with it. Drive mode only.',
      inputSchema: {},
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    run(async () => {
      const { url, redirectUri } = host.beginLogin();
      return (
        `Ask the person you are helping to open this link and allow access:\n\n${url}\n\n` +
        `Their browser will end on ${redirectUri}?state=...&code=... and show a connection error. That is expected. ` +
        'Ask them to copy the WHOLE address bar and give it to you, then call drive_login_finish with it.'
      );
    }),
  );

  server.registerTool(
    'drive_login_finish',
    {
      title: 'Finish Google sign-in',
      description: 'Finish signing in with the address the browser ended on. Paste it whole: it holds a one-time code. Nothing secret comes back; the sign-in is kept by this server and never leaves it.',
      inputSchema: { redirectUrl: z.string().max(4096).describe('The whole http://127.0.0.1:.../?state=...&code=... address from their address bar') },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    run(async ({ redirectUrl }: { redirectUrl: string }) => {
      const state = await host.finishLogin(redirectUrl);
      const who = state.account ?? 'the account';
      return state.ready ? `Signed in as ${who}. Serving "${state.served}".` : `Signed in as ${who}. ${state.reason}`;
    }),
  );

  server.registerTool(
    'drive_list_folders',
    {
      title: 'List Drive folders',
      description:
        'Folders this Google account can reach, to choose the one that holds the notebook. With no query: the top of My Drive (and, with the whole-Drive permission, what is shared with the account). ' +
        'With a query: folders by name anywhere this server can see, the only way to find a folder from a computer backed up to Drive. Drive mode only.',
      inputSchema: { query: z.string().max(200).optional().describe('Part of a folder name; leave out to browse') },
      annotations: { readOnlyHint: true },
    },
    run(async ({ query }: { query?: string }) => {
      const folders = await host.listFolders(query);
      if (folders.length === 0) return host.state().scope === 'file' ? 'No folders found. With the default permission only folders Markdown Notebook made can be seen.' : 'No folders found.';
      return folders.map((f) => `${f.id}  ${f.name}  [${f.where}]`).join('\n');
    }),
  );

  server.registerTool(
    'drive_set_folder',
    {
      title: 'Choose the notebook folder',
      description: 'Serve one Drive folder, by id from drive_list_folders, when none is chosen yet (a person changes a chosen one). Every path afterwards is inside it, and nothing outside it can be reached. Drive mode only.',
      inputSchema: { id: z.string().max(200).regex(/^[\w-]+$/).describe('A Drive folder id') },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    run(async ({ id }: { id: string }) => {
      const state = await host.setFolder(id);
      return state.ready ? `Now serving "${state.served}".` : `Folder chosen, but not ready: ${state.reason}`;
    }),
  );

  server.registerTool(
    'list_notes',
    {
      title: 'List notes',
      description: 'What is directly inside a folder of the notebook ("" for the top). Each file says whether this server may write it. Does not go into subfolders.',
      inputSchema: { path: path('Notebook-relative folder, such as "Garden Journal"; "" for the top').default('') },
      annotations: { readOnlyHint: true },
    },
    run(async ({ path: folder }: { path?: string }) => {
      const entries = await host.require().list(folder ?? '');
      if (entries.length === 0) return `(nothing in "${folder || 'the top of the notebook'}")`;
      return entries.map((e) => (e.isFolder ? `DIR   ${e.path}` : `file  ${e.path}  ${e.size ?? '?'}b  ${e.writable ? 'writable' : 'READ-ONLY'}`)).join('\n');
    }),
  );

  server.registerTool(
    'read_note',
    {
      title: 'Read a note',
      description: 'The whole text of a note or other text file. Says whether it could also be written.',
      inputSchema: { path: path('Notebook-relative file, such as "Garden Journal/Spring planting.md"') },
      annotations: { readOnlyHint: true },
    },
    run(async ({ path: file }: { path: string }) => {
      const note = await host.require().read(file);
      return `${note.path}${note.writable ? '' : '  (READ-ONLY: this server cannot change it)'}\n\n${note.text}`;
    }),
  );

  server.registerTool(
    'search_notes',
    {
      title: 'Search notes',
      description: 'Notes whose name or text match. Only in this notebook, and never in its private folder.',
      inputSchema: {
        query: z.string().min(1).max(MAX_QUERY).describe('Words to look for'),
        limit: z.number().int().min(1).max(50).default(25),
      },
      annotations: { readOnlyHint: true },
    },
    run(async ({ query, limit }: { query: string; limit?: number }) => {
      const hits = await host.require().search(query, limit ?? 25);
      if (hits.length === 0) return `Nothing matched "${query}".`;
      return hits.map((h) => `${h.path}${h.writable ? '' : '  (read-only)'}`).join('\n');
    }),
  );

  server.registerTool(
    'append_note',
    {
      title: 'Add to a note',
      description:
        'Add text to the END of a note, sending ONLY the new text. Makes the note if it is not there (its folder must exist). ' +
        'PREFER THIS to write_note whenever you are adding: this server reads what is there and joins them, so nothing already in the note can be lost.',
      inputSchema: { path: path('Notebook-relative file'), content: content('Only the new text to add, not what is already there') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    run(async ({ path: file, content: text }: { path: string; content: string }) => {
      const res = await host.require().append(file, text);
      return `${res.created ? 'Created' : 'Added to'} ${res.path}`;
    }),
  );

  server.registerTool(
    'create_note',
    {
      title: 'Create a note',
      description: 'Make a NEW note. Refused if anything is already at that path, so making cannot quietly become replacing. Its folder must already exist.',
      inputSchema: { path: path('Notebook-relative file, ending in .md'), content: content('The new note\'s text') },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    run(async ({ path: file, content: text }: { path: string; content: string }) => {
      const res = await host.require().create(file, text);
      return `Created ${res.path}`;
    }),
  );

  server.registerTool(
    'write_note',
    {
      title: 'Replace a note',
      description:
        "Replace a note's whole text, or make it. This REPLACES THE WHOLE FILE: anything you leave out is gone. Use append_note to add to a note and create_note to make one; " +
        'use this only when you mean to discard what is there. Refused for read-only files, outside the folders this server may write in, or when the folder does not exist. ' +
        'vault_status says where writing is allowed.',
      inputSchema: { path: path('Notebook-relative file'), content: content('The complete new text') },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    run(async ({ path: file, content: text }: { path: string; content: string }) => {
      const res = await host.require().write(file, text);
      return `${res.created ? 'Created' : 'Replaced'} ${res.path}`;
    }),
  );

  return server;
}

/** Started as a program (not imported by a test). */
function isMain(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  // Nothing but protocol may reach stdout: a stray line there breaks the stream.
  console.log = (...args: unknown[]) => console.error(...args);
  const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const host = new VaultHost({ appDir });
  await createMcpServer(host).connect(new StdioServerTransport());
  const state = host.state();
  // One line, whatever a folder's name holds.
  // eslint-disable-next-line no-control-regex
  const reason = (state.reason ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ');
  console.error(`[markdown-notebook-mcp] ${state.mode} mode, ${state.ready ? 'ready' : `not set up yet: ${reason}`}`);
}

if (isMain()) {
  main().catch((err: unknown) => {
    console.error(`[markdown-notebook-mcp] failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
