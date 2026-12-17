# User guide

What Markdown Notebook does and how it works. The pictures are taken from an invented demo notebook (`npm run docs:screenshots`).

## How it works

- **Your notes are plain files.** A notebook is a folder you choose. Each note is a Markdown (`.md`) file in it, with optional properties (YAML frontmatter) at the top. Subfolders are folders. Nothing is kept in a database or a private format, so the notes open in any editor, and stay yours if you stop using the app.
- **A small server and your browser.** Markdown Notebook is one program that runs on your computer. It reads and writes the notes folder, and serves the app to your browser at <http://127.0.0.1:8870>. It listens only on this computer, works offline, and sends nothing anywhere unless you turn on a feature that says it does.
- **On Windows it lives in the notification area, on a Mac in the menu bar.** The Windows installer adds a tray icon: click it to open the app. The Mac app puts a note icon in the menu bar: click it for its menu. Either menu also opens the notes folder, stops or starts the server, shows the log, and quits.
- **Settings are in `config.json`.** The Windows installer writes it to `%LOCALAPPDATA%\Markdown Notebook\config.json`, and the Mac app to `~/Library/Application Support/Markdown Notebook/config.json`. Otherwise, on Linux and macOS, it is `~/.config/markdown-notebook/config.json`, or `config.json` beside the app. [`config.example.json`](../config.example.json) lists every setting; `notesRoot` is the notes folder. [Version history](#history) is kept in the app's own folder (`%LOCALAPPDATA%\Markdown Notebook` on Windows, `~/Library/Application Support/Markdown Notebook` with the Mac app, `~/.local/state/markdown-notebook` elsewhere), outside the notes folder.

### Light and dark

The app follows your system's light or dark setting, and changes with it, unless you choose one under [Appearance](#appearance). Text, code and controls are drawn to stay easy to read in both. Two colour palettes, Classic and Sage, each come in light and dark. The pictures in this guide show Classic in the dark theme.

### Where it runs

On a Windows PC or Mac, or on your own always-on Linux server that all your devices open over Tailscale. See [Choosing a setup](choosing-a-setup.md) and [Running on a Linux server](server-setup.md).

### Syncing between computers

- **Any cloud folder (simplest):** choose a notes folder inside OneDrive, Dropbox or Google Drive for desktop, and that program syncs it. See [Syncing with OneDrive, Dropbox and others](cloud-folder-sync.md).
- **Google Drive, built in:** the app syncs with Google Drive itself, through the Drive API. It's how a Linux server gets your notes into Drive. See [Google Drive sync](#google-drive-sync).
- **Your own computers, no cloud:** laptops keep a full copy of a notebook in step with your server over Tailscale, with a small sync client, and keep working offline. Edits on both sides are merged, or kept side by side when they clash. See [Peer sync](peer-sync.md).

## Features

The app is being built piece by piece; the [roadmap](roadmap.md) says what comes next.

### The start page

With the notes folder ready, the app opens straight to your notes. When no folder is set, or the folder can't be found (a cloud or removable drive that isn't connected yet), it shows the start page instead, saying what is wrong and what to do. It shows only the folder's name, never its whole path, and picks the folder up when it appears.

![The start page, when the notes folder can't be found](images/start-page.png)

### Notes

A note is a Markdown file (`.md`) in the notebook. The folder tree on the left lists them; click one to open it. The address in the browser names the open note (and your other tabs: see [Tabs and split panes](#tabs-and-split-panes)), so a bookmark or a reload opens the same note, and Back returns to the one before.

- **Four views.** The buttons in the note's header switch between **Blocks** (the note as separate cards: see [Blocks](#blocks)), **Preview** (the note as it reads, for reading), **Live** (edit it while it looks like the preview) and **Source** (edit the file's text exactly). Notes open in Blocks at first; the app remembers Blocks, Preview or Live as your choice, while Source is only for the note you opened it on. See [Editing](#editing).
- **The header** above the note: see [The note header](#the-note-header).
- **Properties** (YAML frontmatter, between `---` lines at the top) are shown in the header as written, and **Edit properties** opens a panel to change them. See [Properties and tags](#properties-and-tags).
- **Links** to web pages open in a new tab. A link to another note, such as `[[Tomato soup]]` or `[Soup](../Recipes/Tomato%20soup.md)`, opens that note here (with Ctrl, in a new tab: see [Tabs and split panes](#tabs-and-split-panes)), and a link to a picture or PDF in the notebook opens that file. See [Links and backlinks](#links-and-backlinks) and [Attachments](#attachments).
- **Pictures from other websites** (`![](https://…)`) are not shown, so opening a note never tells someone else's server that you read it.
- **In the tree** a note is shown by its title (the `title` property) when it has one, and by its file name otherwise. A note with `starred: true` in its properties has a **★** beside it.
- **New note:** point at a folder and click its **＋**, type a name and press **Enter** (**Esc**, or clicking somewhere else, stops). Today's note, the date picker and **Ctrl+O** (see [Find or create a note](#find-or-create-a-note)) make notes too.
- **A note's buttons** show when you point at its row: **⧉** copies where the note is on the computer running Markdown Notebook (its full path, for a terminal or an AI session there; it shows **✓** once copied), **✎** renames its file (type the new name in the box that opens, then **Enter**), **➦** moves it to another folder (pick one and click **Move**), **🔒** makes it private (see [Private notes](#private-notes)) and **🗑** deletes it: click **🗑**, then the **✓** that takes its place. Renaming or moving a note keeps it open, with anything you were typing. A deleted note can be brought back from [version history](#history) while that is on.

The app writes every change as a whole new file and then swaps it in, so a crash or a sync program never sees half a note. It never overwrites a change made somewhere else, and a note changed in another program refreshes by itself: see [Changes from other programs](#changes-from-other-programs).

![A note open in Preview, beside the folder tree](images/notes-preview.png)

#### The note header

The header above a note says what it is and holds the note's tools:

- **The first line:** the note's name, its place in the notebook, **⧉ Copy path**, and the note's `title` property when it has one. On a daily note, **‹** and **›** step to the daily notes before and after it. A `theme` property (`theme: Planting out`) is shown at the right, in italics.
- **⧉ Copy path** copies where the note's file is on the computer running the app, such as `C:\Users\you\Notes\Garden Journal\Spring planting.md`, ready to paste into another program or an AI tool that reads the file itself. On a server it is the path on the server.
- **The frontmatter,** exactly as the file has it, `---` lines and all, under a line down its left side. A long one shows its first eight lines with **Show all N lines** to see the rest. Clicking it opens **Source**, where it can be changed as written; **Edit properties** opens the panel that changes one property at a time (see [Properties and tags](#properties-and-tags)). It is shown in Blocks and Preview; Live shows the frontmatter in the note's text itself, and Source has the file as it is.
- **Linked from:** the notes that link to this one, one chip each. Click one to open it (with Ctrl, in a new tab). The full list, with the line each link is on, is below the note (see [Links and backlinks](#links-and-backlinks)).
- **The tools:** **⠿ Freeform** (in Blocks), the four views, and **＋ Add block** in Blocks or **📎 Attach** in the other views.
- **▾** folds the header to its first line, leaving more room for the note; **▸** opens it again. Folded, **＋ Add block** stays. The app remembers it, for every note; on a phone the header starts folded.

![A daily note's header: its place, Copy path, the frontmatter as written, the theme and the notes that link to it](images/note-header.png)

![The header folded to one line](images/note-header-folded.png)

### Folders

Folders in the tree are the folders in your notebook, so a folder made in Explorer, Finder or another editor simply appears. Click a folder to open or close it; the app remembers which are open.

- **New folder:** click **🗀 New folder** above the tree for one at the top of the notebook, or a folder's **🗀** for one inside it, then type its name and press **Enter**.
- **A folder's buttons** show when you point at its row: **⧉** copy its full path, **✎** rename, **🗀** new folder inside, **＋** new note inside, **➦** move, **🔒** make private and **🗑** delete. You can also drag a note or a folder onto another folder, or onto the empty space below the tree to move it to the top.
- **Deleting a folder** deletes everything in it, so the app first says how many notes that is and waits for **Delete** (or **Cancel**, or **🗑** again).
- **⊟ Collapse** closes every open folder.
- **⇅ Sort** chooses the order of each folder: **Journal first, then name** (the usual one: notes named by date, such as `2026-03-14`, newest first, then the rest A to Z), by file name A to Z or Z to A, by when notes were last changed, or by when they were made. Folders always come first, by name. **⇅ Sort** is highlighted while the order is not the usual one.
- **On a touch screen** the buttons are behind each row's **⋯**, and a note has one more, **⊞**, to open it in a new tab.

Folders starting with a dot (such as `.git` or `.obsidian`) belong to other programs and are not shown.

#### Files in the tree

Files that are not notes are listed too, after the notes in their folder, each with an icon for what it is: 🖼 a picture, 📕 a PDF, 🎵 a recording, 🎬 a video, 📄 text (code, CSV, settings, logs and other plain text) and 📦 anything else. The attachments folder is listed like any other. Click a file to open it in a tab (with Ctrl, in a new tab), or point at it and click **⧉** to copy its full path: a picture, recording or video shows in the app; a PDF shows in the page, in the browser's own PDF viewer (see [PDFs](#pdfs)); text is shown as plain text (up to 2 MB; a bigger file is offered as a download); anything else gets a button to download it. At the top of an open file are its icon, name, size and when it last changed, its place in the notebook below them, and buttons: **Copy path** (its full path on the computer running the app, as **⧉** gives), **Open in new tab** (for every file the app can show), **Download**, and **✕** to close the tab. Files are shown read-only, and text is only ever shown as text: an HTML page in the notebook shows its source and runs nothing. With **Journal first, then name** the files come after the notes; every other order mixes notes and files together.

![Files beside the notes, and a CSV file open as text](images/files-in-tree.png)

#### PDFs

A PDF opens in the page, in your browser's own PDF viewer, with its pages, zoom, search and printing: click it in the tree, find it with **Ctrl+O**, or click a link to it in a note. **Open in new tab** shows it on its own, and **Download** saves a copy.

The PDF is shown read-only from the notebook, and no other website can show the notebook's PDFs in its pages. A file is shown as a PDF only if it really is one (it starts with `%PDF-`): anything else named `.pdf` is offered as a download, with the 📦 icon.

A PDF is shown by your browser's own viewer, which the app can't fully fence in. Nothing in a PDF can act as the app, but Chrome runs a PDF's own scripts (one can pop up a message box), and a link in a PDF opens in the whole tab. So while a PDF is shown, your browser asks before the tab leaves the app (**Leave site?**), whether for a link in the PDF or for closing or reloading the tab. Choose **Cancel** to stay. Open PDFs you don't trust with **Download** instead.

![A PDF shown in the page](images/file-pdf.png)

Note and folder names must work the same on Windows, macOS and Linux, so a name can't contain `\ / : * ? " < > |`, start with a dot, or end with a dot or a space. It can't be a name Windows keeps for devices (`CON`, `NUL`, `COM1`, `LPT1`, `CONIN$` and the like), or end in `~` and a number (`Draft~1`), which Windows uses for short names. Notes and folders already named like that stay on disk but are not listed.

![A folder's buttons, and a starred note](images/tree-row-actions.png)

![The sort orders](images/tree-sort.png)

![A new folder's name, typed in the tree](images/tree-new-folder.png)

![Deleting a folder says what it holds first](images/delete-folder.png)

#### Private notes

**🔒** on a note's or folder's row hides it from AI tools. It moves to a folder named `private` at the top of the notebook, keeping its own path inside it (`Recipes/Tomato soup.md` becomes `private/Recipes/Tomato soup.md`), and the app asks first (**Hide from AI**, or **Cancel**). It is still yours: the app shows, searches and edits it like any other note, version history keeps it, and sync (Google Drive, OneDrive and the like) carries it as before. What skips the `private` folder is everything that hands notes to an AI: the [export for AI tools](#export-for-ai-tools), and the [MCP server](mcp-server.md). To undo, move it back out of `private`.

Private is a place, not a mark in the note, so nothing has to read a note to know to leave it out. Any folder named `private` at the top of the notebook counts, in any letter case.

![Making a note private asks first](images/make-private.png)

### Tabs and split panes

Each note you open has a tab above it, so you can keep several notes to hand and go back and forth between them. The editor area can also be split into as many as four panes side by side, to read one note while you write another.

- **Open a note in a new tab:** hold Ctrl (Cmd on a Mac) as you click it, or click it with the middle mouse button. This works in the folder tree, in search results, in the *Linked from* list and on links inside notes. A plain click shows the note in place of the tab in front, or goes to its tab if it already has one.
- **A new, empty tab:** click **＋** after the tabs. It says *No note is open here*; the next note you open goes in it.
- **Each tab keeps its place:** going to another tab and back finds the note as you left it: scrolled to the same spot, with the cursor where it was and Ctrl+Z still undoing what you typed.
- **Switch tabs** by clicking them. **Close** one with its **✕**, with the middle mouse button, or with **Ctrl+W**. **Ctrl+Tab** goes to the next tab and **Ctrl+Shift+Tab** to the one before. Most browsers keep Ctrl+W and Ctrl+Tab for their own tabs, so the app also takes **Alt+W** to close and **Alt+PageDown** / **Alt+PageUp** to go round.
- **Reorder** tabs by dragging them along the strip, or drag one onto another pane's strip to move it there.
- **Split:** **◫** at the right of a pane's tab strip opens a new pane to its right, starting with the note in front. You can have up to four. Each pane has its own tabs; the sidebar, Find (Ctrl+O) and the History panel work on the pane you last clicked in, which has a coloured line along its tab in front. Drag the bar between two panes to resize them. Closing a pane's last tab closes the pane.
- **Drag to split:** drag a tab, or a note from the folder tree, onto a pane. The pane shows where it will land: near its left or right edge, in a new pane on that side; in the middle, in that pane. A note dragged onto a tab strip opens in a new tab there.
- **The same note in two panes** stays in step: what you type in one appears in the other once it is saved. Changes from other programs, renames and moves reach every tab.
- **With the keyboard:** Tab moves onto a pane's tab strip; the arrow keys, Home and End go along it, Shift with an arrow moves the tab, and Delete closes it. The bars between the panes take the arrow keys too.
- **Remembered:** the tabs, the panes and their sizes are kept in this browser for each notebook, and come back when you open the app again. Each browser window keeps its own: reloading a window brings back its tabs, two windows on the same notebook don't change each other's, and a new window starts with the tabs last used. Tabs of notes deleted meanwhile are left out.
- **In the address:** the address bar names the note in front and, once you have more than one tab, every tab and pane too: which tabs are in which pane, the one in front of each, the panes' widths and the pane you were working in. Copy the address to open the same tabs and panes in another window, another browser or on another device (one that can reach the app), or bookmark it to come back to them. An address with tabs in it opens those tabs instead of the ones last used there; tabs of notes that aren't in the notebook are left out. Back goes to the note in front before, without closing tabs.

On a narrow screen such as a phone the panes are stacked one above the other, and with a single tab the strip is not shown.

![Three notes in tabs, and a fourth in a second pane beside them](images/tabs-split.png)

![A note dragged from the tree to the right edge of a pane, to open beside it](images/tabs-drop.png)

### The sidebar

The sidebar has the notebook's name at the top, then two tabs and a row of small buttons:

- **Notes** shows **Today**, the calendar, the search box and the folder tree.
- **Insights** has: your daily-note streak and **This day last year** (see [Streak and this day last year](#streak-and-this-day-last-year)); chips that pick notes out, **★ Starred** (notes with `starred: true` in their properties) and one for each tag (the 100 most used, with **Show all** for the rest), which go back to **Notes** with the search box showing them (`is:starred`, or `tag:garden`); **Attachments**, where you can find and delete attachments no note uses (see [Unused attachments](#unused-attachments)); and **Recently edited**, the notes you changed last, each with its place in the notebook and, when it has a `theme` property (`theme: Planting out`), that theme in italics.
- **«** hides the sidebar, so the notes have the whole window. A thin bar with **»** stays at the edge to bring it back; **Ctrl+\** does both.
- **⇄** moves the sidebar to the other side of the window. The app remembers which.
- **☾** or **☀** switches between dark and light (the same choice as **Theme** under [Appearance](#appearance)).
- **◈** opens Google Drive sync, when it is turned on. It shows **◈!** when sync needs you: to connect, or to confirm a large deletion (see [Google Drive sync](#google-drive-sync)).

If version history stops working (the disk is full, say, or git can't be found), a red note at the top of the sidebar says so, in the server's own words, until it works again. It is checked every minute. Nothing shows while history works or is turned off.

![The sidebar's Insights tab](images/sidebar-insights.png)

![Recently edited, with a daily note's theme](images/recent-theme.png)

### Appearance

The **Appearance** button at the top right opens a small panel. Changes apply at once and are remembered in this browser (each browser, and each computer, keeps its own).

- **Theme:** **System** follows your computer's light or dark setting (the default); **Light** or **Dark** keeps that one whatever the system says. The chosen theme is in place before the page is drawn, so it doesn't flash the other. On a phone, the status bar takes the colour of the theme and colours chosen here.
- **Colours:** **Classic** (the default: greys with an indigo accent) or **Sage** (warm greys with a green accent). Each has a light and a dark version, so the theme above still chooses between them.
- **Text size:** **A−** and **A+** make the notes' text smaller or larger (13 to 22 pixels; 16 is usual), in every view. The rest of the app stays the same size; your browser's zoom (Ctrl and + or −) changes everything.
- **Note width:** how wide a line of a note can be: **Narrow**, **Medium** (the usual), **Wide**, or **Full width** to use the whole pane.
- **Sidebar:** untick **Show the sidebar** (or press **Ctrl+\**, or **«** in the sidebar's tab row; **»** at the window's edge brings it back) to hide the folder tree and give the notes the whole window. Drag the bar between the sidebar and the notes to make it wider or narrower, or focus the edge with Tab and use the arrow keys; double-click it for the usual width.
- **Reset all** goes back to how the app comes.

![The Appearance panel](images/appearance.png)

![The same, in the Sage colours](images/appearance-sage.png)

#### Links and settings from an older install

Markdown Notebook replaces an earlier app that kept notes the same way. If you used it in this browser, at the same address:

- **Its note links still work.** That app's address for a note was `/n/<Folder>/<Note>`, such as `http://127.0.0.1:8870/n/Garden%20Journal/Seed%20swap`. Opening one, from a bookmark or another note, opens that note here; the address then changes to this app's own (`?note=Garden+Journal/Seed+swap.md`). A link whose path could reach outside the notebook (a `..` in it, say) opens the app as its plain address does, without that note.
- **Its settings in this browser come along, once.** The first time Markdown Notebook opens, it copies the theme, the sidebar's width, side and whether it was hidden, the folder sort, Auto-save, the folded note header, the live view, the notebook used last, the open folders and the open tabs (with the note it had open last in front), each where this app has no choice of its own yet. Each value is checked first; one this app doesn't know is left out. That app's own copies stay as they were.

A browser keeps settings per address: at a different port than that app's, there is nothing to bring over, and the settings start fresh.

### Editing

**Live** mode shows the note as it will read while you type: headings are large, **bold** is bold, lists have bullets, tasks are checkboxes, and tables and code blocks are drawn whole. The line the cursor is on shows its Markdown, so you can see and change it. **Source** mode shows the file's text exactly, in a fixed-width font. Both edit the same text, so you can switch at any time.

![Live mode: the line with the cursor shows its Markdown](images/editor-live.png)

![Source mode: the file as it is](images/editor-source.png)

- **Saving:** click **Save** at the right of the header, or press **Ctrl+S** (Cmd+S on a Mac). **Save** is lit while there is something to save. Tick **Auto-save** in the header to save a moment after you stop typing instead (no Save button then); the app remembers the choice, for every note. It starts off. *Not saved* shows beside the note's name if a save failed. A note with Windows line endings keeps them. See [Saving and unsaved changes](#saving-and-unsaved-changes).
- **Tasks:** `- [ ] Something to do` is a checkbox. Click it, in Preview or in Live mode, to tick it off; the note is saved straight away.
- **Code:** a fenced code block that names its language (` ```ts `, ` ```python `, ` ```powershell ` and about twenty more) is coloured, with the language's name above it. **Copy** puts the code on the clipboard.
- **Keys:** Ctrl+B for bold and Ctrl+I for italic (Cmd on a Mac), Tab to indent, Ctrl+Z to undo. **Ctrl+click** (Cmd+click) adds another cursor, to type in several places at once; a click without it goes back to one.
- **Smart paste:** text copied from a web page, Word or Google Docs arrives as Markdown: headings, lists, bold, underline, links and tables keep their shape. Plain-text lists are tidied too: `•` bullets and Word's `o` sub-bullets (indented, or pasted from Word) become `- `, and `1)` becomes `1.`. In a block card, a pasted list or heading starts on a line of its own, so it shows as one. Code copied from a code editor, and anything pasted into a code block, arrives exactly as it was.

![Ticking off tasks in Preview](images/task-list.png)

![A coloured code block with its Copy button](images/code-block.png)

### Blocks

**Blocks** shows a note as a column of cards, one card per block. A block is a part of the note: everything up to the first `<!-- block 2 -->` line is the first block, and each `<!-- block N -->` line starts the next. The lines are ordinary Markdown comments, so the note is still one plain `.md` file that reads top to bottom in any editor, Obsidian included, which hides them. A note without such lines is one block, and its file is not changed by looking at it here. [Note format](note-format.md#blocks) has the details.

- **Edit a block:** double-click it, or press **✎ Edit** on its card. The card becomes a text editor with buttons for bold (**B**), underline (**U**), highlight (**H**, written `==like this==`), larger (**A+**) and smaller (**A−**) selected text, a link, a heading, bullet, numbered and checkbox lists, and **📎** to attach a file where the cursor is. Typing `[[` offers the notes it could link to (↑ ↓ to choose, Enter or Tab to take one, Esc to close the list).
- **Saving:** **Save** (or **Ctrl+Enter**) saves the note and closes the editor; **Cancel** (or **Esc**) puts the block back as it was. With **Auto-save** ticked, typing is saved a moment after you stop, and **Done**, **Esc** or **Ctrl+Enter** closes the editor. Ctrl+Z inside it undoes typing. A note with Windows line endings keeps them.
- **Add a block:** **＋ Add block** at the top adds an empty one at the end of the note; double-click it to write in it. In an empty note it fills the first block instead.
- **Delete a block:** **✕** on its card. The `<!-- block N -->` lines that are left are numbered 2, 3, 4… again. Version history keeps the old note, if you change your mind.
- **Split or join blocks:** type a `<!-- block N -->` line (on its own, with a blank line before and after) in a block, or in Source mode, to split it; delete one in Source mode to join two blocks. The number in the line doesn't matter: blocks go in the order of the file, and the app numbers them again the next time it adds or removes one. Such a line inside a fenced code block is just code.
- **Click** a task's box to tick it, a link to follow it, a code block's **Copy** to copy it, and **📎 Attach** (or drop files on a card) to add pictures or files to the end of that block.
- **Size a picture:** drag the small handle at a picture's bottom-right corner. Let go and the new width is written into the note and saved at once: `{width=300}` after a Markdown picture, or `|300` at the end of an Obsidian embed (`![[seedlings.png|300]]`), so other editors that read those sizes show it the same. Widths are kept between 16 and 4000 pixels, and a picture can't be dragged wider than its card. See [picture sizes](#attachments).

Properties are not part of any block: the properties panel above the cards shows them, as in the other views.

![A note in Blocks view: one card per block](images/blocks.png)

![Editing one block, with its formatting buttons](images/blocks-edit.png)

![Sizing a picture in a block by dragging its corner](images/blocks-picture-resize.png)

#### Freeform board

**⠿ Freeform** (beside **＋ Add block**, in Blocks view) turns the note into a board: each block is a card you can put anywhere. **☰ Column** turns it back. Each note remembers which it is.

- **Move a card:** drag the **⠿** handle at the top of it.
- **Size a card:** drag its bottom-right corner. Text that doesn't fit scrolls inside the card.
- **Text size:** **A−** and **A+** on a card make all its text smaller or larger, on the board only (the selected-text **A+** and **A−** while editing change the note itself).
- **Add a block here:** right-click an empty part of the board. **＋ Add block** at the top adds one below the others.
- Everything else works as in the column: double-click to edit, **✕** to delete (the cards below keep their places).

Where the cards are is kept beside the note, never in it: in a `.layout` folder at the top of the notebook, which other editors don't show (see [Note format](note-format.md#layouts)). The note itself still reads top to bottom, in the column's order, in any editor. The layout goes with the note when you rename, move or delete it (or its folder) in the app, version history keeps it, and Google Drive sync copies it to your other computers. A block added in another editor appears below the arranged cards; deleting the `.layout` folder only puts every board back to a column.

![A note as a freeform board](images/blocks-freeform.png)

### Saving and unsaved changes

With **Auto-save** off (as it starts), what you type waits for **Save**:

- **Opening another note** while the one in front has unsaved changes opens it in a new tab, so nothing is lost: the note with the changes keeps its tab, and its typing is still there, unsaved, when you go back to it. The same goes for switching to another tab.
- **Closing its tab** asks first: **Keep editing**, or **Close without saving**. Closing a tab behind another that holds unsaved typing shows that note first, and asks.
- **Closing or reloading the page** has the browser ask whether to leave. Either way, what you typed is kept in this browser and offered again when you open the note (see [Changes from other programs](#changes-from-other-programs)).
- **Switching notebooks** (or removing one from the list) asks first: **Leave without saving** goes, keeping your typing in this browser as a draft; or stay.
- Renaming or moving the note, or restoring a version, saves it first, as before.

![Closing a tab with unsaved changes asks first](images/tab-close.png)

### Changes from other programs

The app watches the notebook folder. When a note or folder changes outside the app (you edit a note in another editor, a script writes one, or OneDrive, Dropbox or Google Drive for desktop brings in a change from your other computer), the folder tree updates by itself within a second or two. Browser tabs open on the same notebook stay in step the same way: a note saved in one tab shows its new text in the others. However many tabs are open, the browser keeps a single connection to the app for this.

- **The open note, with nothing unsaved,** simply shows the new text. You don't have to do anything.
- **In Blocks view, each block is saved on its own,** as in the original: the save is checked against that block only. A change made elsewhere to *another* block (in Obsidian, by an AI app adding to the note, by a sync), or to the note's properties, is not a conflict: it shows up in the other cards, and the block you are editing stays open with your typing in it, then is saved on top. Only a change to the same block stops saving and asks, as below.
- **The open note, while you have unsaved edits,** stops saving and says so, so neither version is lost. **Show what you wrote** shows your text, to read or copy. Choose **Show the file and drop my edits** to see the note as it is now, or **Keep my version** to save yours over it.
- **A note deleted or moved by another program** while it is open says so; anything you typed is still on the screen to copy. A note renamed or moved in another tab of the app stays open under its new name.
- **Unsaved edits survive a reload.** Until a note is saved, what you typed is also kept in the browser. If the page is closed or reloaded, or the server was not running, opening the note again brings your edits back, unsaved, and you choose: **Keep my version** saves them, **Show the file and drop my edits** discards them. Unsaved edits are kept in this browser only, for 30 days at most.

Every save also says which version of the note it replaces, so even a change the app hasn't noticed yet is never overwritten: the save is refused and you get the same choice.

Folders and files whose names start with a dot, and other programs' temporary files (such as `~$Report.docx`), are not watched. On Windows and macOS the app asks the system to tell it about changes; where that isn't possible (some network drives, or a Linux server at its limit of watched folders), it looks for changes every few seconds instead.

![Unsaved edits, and the note changed in another program](images/changed-elsewhere.png)

### Properties and tags

Properties are facts about a note, kept at the top of its file as YAML frontmatter, the way Obsidian and many other Markdown tools keep them:

```yaml
---
title: Spring planting
tags: [garden, plans]
date: 2026-03-02
---
```

The note's header shows them exactly as written (see [The note header](#the-note-header)); a click there opens Source. **Edit properties**, under them, opens a panel above the note that shows them one row each, in every view, to change them one at a time (**Hide properties** closes it; the app remembers which):

- **Text** (`title`, `status`, anything else): click the value, type, and press **Enter** or click away.
- **Dates** (a property called `date`, `day` or `due`, holding a date such as `2026-03-02`) get a date picker.
- **Lists** (`tags`, `aliases`, or any `[a, b]` list) are shown as chips. Type in the last box and press **Enter** to add one (several at once with commas); **×** removes one. A tag is written without `#`.
- **+ Add property** adds one by name; the **×** at the end of a row removes it.
- Anything more complicated (a nested list of settings, several lines of text) is shown as written; change it in **Source** view. So are lines in the frontmatter that aren't a property the panel can show (a comment, a property written twice, a very long line), marked **(as written)**, so nothing in the frontmatter is out of sight.

A change rewrites only that property's own lines and saves at once, like typing does, including the check that the note hasn't changed somewhere else meanwhile. Everything else in the file stays exactly as it was: other properties and their order, comments, quoting, Windows line endings, and the note below. **Live** view shows the frontmatter at the top of the text, as written, in a fixed-width font beside a line, where it can be edited like the rest; **Source** view shows the file as it is.

Tags can be searched: `tag:garden` in the search box finds every note tagged `garden` (see [Search](#search)).

![The properties panel above a note](images/properties.png)

### Daily notes and templates

A daily note is a note for one day, named by its date: `Calendar/2026-03-14.md`. They are ordinary notes in an ordinary folder (`Daily`, unless `dailyFolder` in `config.json` or the notebook's settings names another; a notebook started with the [recommended layout](#the-recommended-layout) uses `Calendar`), so they sort, search and sync like the rest.

- **Today**, above the folder tree, opens today's note, and makes it first if there isn't one yet.
- **The calendar** button beside it shows a month. Days that have a note are bold, with a dot; today is outlined; the day open now is filled in. Click any day to open its note, or make it. **‹** and **›** change the month.
- **On a daily note,** the date is written out beside its name, and **‹** and **›** go to the daily notes before and after it. They skip days without a note, so stepping back through a journal never makes empty notes; use the calendar to make one for a missed day.

![A daily note with the calendar open](images/daily-note.png)

#### Streak and this day last year

The sidebar's **Insights** tab keeps count of your journal:

- **The streak** is how many days in a row have a note, up to today. It stays alive until today ends: until you write today's note, it counts the run up to yesterday. Below it, **longest** is the longest run there has been, and **entries** how many notes count.
- **This day last year** appears when there is a note for the same day a year ago (28 February, for 29 February). Click it to open that note: the daily note, when there is one.

A note counts for the day in its `date` property (`date: 2026-03-14`), or else, when it is named as a day (`2026-03-14.md`), for that day, wherever it is in the notebook. A daily note counts as soon as it exists. The day is your browser's, so a server in another time zone counts the same days you do.

![The streak and this day last year, in the Insights tab](images/sidebar-insights.png)

#### Templates

A template is an ordinary note in the `Templates` folder (or the folder `templatesFolder` in `config.json` or the notebook's settings names). A notebook with an `AIOS/templates` folder and no `Templates` folder uses `AIOS/templates`, as in the [recommended layout](#the-recommended-layout); a notebook from an [older install](install.md#moving-from-an-older-install) keeps a `templates` folder inside a top-level folder, as older installs used. A new note can start as a copy of one, with these filled in:

| Placeholder | Becomes |
| --- | --- |
| `{{title}}` | the new note's name |
| `{{date}}` | the date, such as `2026-03-14` (for a daily note, its own day) |
| `{{time}}` | the time it was made, such as `09:05` |

In the template's properties (its frontmatter), a placeholder is written as YAML, in quotes where needed, so a note named `Robin: plans` still has a valid `title`. In a block of text (a property written `summary: |` with the text on the lines below), the name goes in as it is.

- **A new daily note** starts from the template called `Daily`, when there is one. Without it, a daily note starts empty.
- **A new note** (a folder's **＋**) can start from any template: once the `Templates` folder holds one, a **From** list under the name box offers a blank note or a template. Pick one and press **Enter** or click **Create**.

The demo notebook's `AIOS/templates/Daily.md`, for example:

```markdown
---
date: {{date}}
tags: [daily]
weather:
---

# {{date}}

## Garden

## Notes
```

![Choosing a template for a new note](images/new-from-template.png)

**Applying a template to a note you already have:** **⧉ Template** in the note's header (there once the `Templates` folder holds a template) opens a bar under the tools. Choose a template, then:

- **Append** keeps everything in the note. Properties the template has and the note doesn't are added to its frontmatter (a property the note already has keeps its own value), and the template's text goes below the note's. A template that brings nothing new changes nothing.
- **Replace…** writes the template over the note, as a new note made from it would be. It asks first, in the bar; **Keep what's here** goes back. With version history on, **↶** brings the note back (see [History](#history)).

Placeholders are filled in as for a new note, with this note's name, and a daily note's own day. The note is saved at once, with the same check as any save that it hasn't changed somewhere else meanwhile. **⧉ Template** waits while the note has unsaved changes: save them first.

![Applying a template to a note that already exists](images/apply-template.png)

### Attachments

Any file can go in a note: pictures, recordings, videos and PDFs show in it, and anything else (a Word document, a spreadsheet, a zip) is a link to the file. They are saved as ordinary files in the notebook's `attachments` folder (or the folder `attachmentsDir` in `config.json` names), and the note links to them with plain Markdown, so they show in other editors too.

- **Attach a file:** click **Attach** above the note and pick one or more files, drag files from Explorer or Finder onto the note, or paste a picture (a screenshot, say) with **Ctrl+V**, in the editor or in a block card. When the clipboard holds a picture and text together, the picture is what gets pasted. In Live and Source the link goes where the cursor is (where you drop the file, when you drop one); in Preview it goes at the end of the note.
- **What can be attached:** any file but a note, up to 50 MB each (`maxUploadMB` in `config.json` changes the limit). Pictures (PNG, JPEG, GIF, WebP, AVIF, SVG), sound (MP3, M4A, Ogg, WAV), video (MP4, WebM) and PDFs show in the app, and for these the app checks that a file really is what its name says. Programs, scripts and shortcuts (such as `.exe`, `.msi`, `.bat`, `.ps1`, `.js`, `.sh`, `.lnk`, `.url`) can be attached too, but the app never opens them: they are only ever downloaded, as plain files, for you to decide what to do with. A file never replaces another: a second `photo.png` is saved as `photo 2.png`. A pasted picture is named by when it was pasted, such as `Pasted image 20260314090507.png`.
- **What goes in the note:** a picture, recording or video is embedded, `![Seedlings](../attachments/seedlings.png)`, so it shows in place; anything else is a link with a paperclip, its name and its size, `[📎 Seed list.pdf (923 bytes)](../attachments/Seed%20list.pdf)`. Links are written from the note's own folder, which is what most Markdown editors expect.
- **Obsidian's embeds work too:** `![[seedlings.png]]` shows the picture, found by its name anywhere in the notebook, and `![[seedlings.png|300]]` shows it 300 pixels wide (`|300x200` sets the height as well, and `|Seedlings|300` gives it alt text too). An embed that names no file is marked *Missing*.
- **Picture sizes:** `{width=300}` straight after a picture, as in `![Seedlings](../attachments/seedlings.png){width=300}`, shows it 300 pixels wide, in Preview, Blocks and Live. A width is a whole number of pixels, kept between 16 and 4000; anything else (`{width=50%}`, say) is left as text. Other editors show the picture at its own size, with `{width=300}` after it as text.
- **In the note:** pictures show as pictures, in Preview, Blocks and Live. In Live, the line the cursor is on shows its Markdown, to edit, with the picture still drawn below it. Recordings and videos get a player. Click a link to a PDF or another file to open it in the app: a PDF shows in the page (see [PDFs](#pdfs)); any file can be downloaded.

The app only shows files from the notebook; a picture from another website still isn't loaded. Files are shown read-only, and an SVG picture can't run anything in the app. The tree lists the attachments folder and its files (see [Files in the tree](#files-in-the-tree)).

![A note with a picture, a recording and a PDF attached](images/attachments.png)

![Live mode: a picture's Markdown with its size, and the picture below it](images/picture-sizes.png)

#### Unused attachments

Deleting a link from a note leaves its file in the attachments folder, in case another note uses it, or you want it back. **Find unused attachments…**, under **Attachments** in the sidebar's **Insights** tab, lists the files there that no note mentions (by name, in any form). Tick the ones to delete and click **Delete selected…**; the app asks once more first. Nothing is ever deleted without that, and a file that a note started using in the meantime is kept. Deleted files can't be brought back from the app.

![Unused attachments, one ticked to delete](images/unused-attachments.png)

#### YouTube videos

A link to a YouTube video, such as `[Hardening off seedlings](https://www.youtube.com/watch?v=…)` or a bare `https://youtu.be/…`, is shown as a player: in Preview, in a block card, and in Live when the link is alone on its line. `watch`, `youtu.be`, Shorts, `embed` and `live` links all work, and so does `![](a video link)`, captioned *Watch on YouTube*. The note itself keeps the plain link, so it reads the same in any other editor.

- **Nothing is loaded until you click ▶.** Until then the player is a plain frame drawn by the app: no thumbnail, no request to YouTube, so opening a note tells nobody anything.
- **Clicking ▶** loads YouTube's privacy-enhanced player (`www.youtube-nocookie.com`) in place, and the video starts. From then on the player is talking to YouTube, which learns the video, your computer's internet address and the app's address (such as `http://127.0.0.1:8870`, never which note); see [what leaves the computer](../SECURITY.md#what-leaves-the-computer-when-you-play-a-youtube-video).
- **The link under the player** opens the video on YouTube in a new tab instead.

![A YouTube link in a note, shown as a player that loads when clicked](images/youtube.png)

### Links and backlinks

Notes can link to each other the way Obsidian's do, with the note's name in double brackets. The links are plain text in the note, so they work in Obsidian too.

| Write | Links to |
| --- | --- |
| `[[Tomato soup]]` | the note called *Tomato soup*, wherever it is |
| `[[Recipes/Tomato soup]]` | the note at that path (or whose path ends like that) |
| `[[Tomato soup\|the soup]]` | the same note, showing *the soup* |
| `[[Tomato soup#Method]]` | its *Method* heading |

- **Finding the note:** capital letters don't matter. When two notes have the same name, the one nearest the top of the notebook wins; write more of the path to pick the other.
- **In the note:** links show as links in Preview and in Live (the line the cursor is on shows the brackets). Click one to open its note; a link with a heading opens the note at that heading. A link to a note that doesn't exist yet is shown dashed. Clicking it asks under the note's header, *No note called Pea trellis yet. Create it at Pea trellis?*, naming the exact place: beside the note you are in, or the path written, when it has a folder. **Create note** makes it and opens it; **Cancel** leaves things as they are.

![Clicking a link to a note that doesn't exist yet asks first](images/link-create.png)
- **Typing `[[`** lists the notebook's notes, the eight closest names first. Keep typing to narrow the list, and press **Enter** to put the link in. If another note has the same name, the path is written instead, so the link finds the right one.
- **Linked from:** below each note, the notes that link to it, each with the line its link is on (the note's header lists them too, as chips). It counts `[[links]]` and Markdown links to the note's file. Click one to go there.

![The notes that link to Tomato soup, below it](images/backlinks.png)

![Typing two opening brackets lists the notes](images/link-complete.png)

#### Renaming and moving keeps links working

When you rename or move a note, or a folder with notes in it, links to them in other notes are changed to match: `[[Tomato soup]]` becomes `[[Roast tomato soup]]`, `[soup](../Recipes/Tomato%20soup.md)` gets the new path, and headings and the words shown are kept. A link that still finds the note (a plain name, when the note only moved folder) is left as it is. A moved note's own Markdown links are changed too, so they still lead where they did, to notes and to pictures and attached files alike.

The app asks first, saying how many links in how many notes will change. Each note is saved the way the editor saves it: if one of them changed in the meantime (in another program, say), nothing is renamed or moved, and nothing is changed, so you can try again. Links inside code and HTML comments are left alone. A new name that a wikilink can't hold (one with `[`, `]`, `#` or `^` in it) turns those links into Markdown links, such as `[Soup #2](Soup%20%232.md)`; typing `[[` and picking such a note writes one too. In the properties at the top of a note, wikilinks are only changed to names that keep the properties valid, and Markdown links there are left as they are.

![Renaming a note that other notes link to](images/rename-links.png)

### Search

The box at the top of the folder tree searches every note: its name, its title, its tags and its text. Results appear as you type, in place of the tree; clear the box, or press **Esc**, to get the tree back. **Ctrl+Shift+F** (Cmd+Shift+F on a Mac) puts the cursor in the box.

- **Matches don't care about capital letters.** Every word you type must be in the note, somewhere. Put words in quotes, such as `"seed potatoes"`, to find them together.
- **Best matches first:** notes whose name is what you typed, then names and titles that hold it, then notes that only mention it, those that mention it most first. Each result shows its folder and a line of the text around the match, with the words you searched for marked.
- **Tags:** `tag:garden` (or `#garden`) finds notes tagged `garden`, and `garden/…` tags under it. A tag with spaces goes in quotes: `tag:"seed swap"`. Add words to narrow it down: `tag:recipe soup`. Click a tag under a result to search for it.
- **Starred:** `is:starred` finds notes with `starred: true` in their properties (the **★ Starred** chip under Insights puts it in the box).
- **Files:** below the notes, the files that are not notes (PDFs, pictures, text) whose path holds every word you typed. A file is found by its name and folder, not by what is in it, and a `tag:` or `is:starred` search finds none.
- **Left out:** folders starting with a dot (such as `.obsidian`), and notes in the attachments folder.
- **Very large notes:** a note over 5 MB is found by its name only; its text, title and tags are not searched.

The first search reads the whole notebook; later ones read only notes that changed, so search stays quick with thousands of notes. A note changed in another program is found within a few seconds.

![Search results, with the words found marked](images/search.png)

#### Find or create a note

Press **Ctrl+O** or **Ctrl+P** (Cmd on a Mac), or click **Find or create a note…** at the top of the window. Type part of a note's name or title: the closest are listed, best first (up to 30), and **Enter** opens the one chosen (**↑** and **↓** move through them); **Ctrl+Enter**, or Ctrl+click, opens it in a new tab. Files that are not notes (PDFs, pictures, text) are found by their name too. With nothing typed it lists the notes and files you changed last.

If no note has the name you typed, the last line offers to make it: choose it, or press **Shift+Enter**. With **Ctrl** (**Ctrl+Enter** on it, **Ctrl+Shift+Enter**, or Ctrl+click) the new note opens in a new tab. A plain name is made in the folder of the note you have open (at the top of the notebook when a file is open); a name with a slash, such as `Recipes/Bread`, is a path from the top of the notebook, and any folders in it that aren't there yet are made too.

![Find or create a note](images/quick-open.png)

### History

The app keeps earlier versions of your notes, so a change you regret, or a note you deleted, can be brought back. It uses [git](https://git-scm.com), which must be installed (it is on most Macs and Linux servers; on Windows, install *Git for Windows*). Without git, history is simply off, and the History panel says so.

- **Versions are saved by themselves.** Half a minute after notes stop changing, a version of everything that changed is saved, whether the change was made in the app or in another program (an editor, or a sync program bringing in your other computer's changes); while changes keep coming, at least every five minutes. **Save a version now** in the History panel saves one at once, before a big change say.
- **See a note's versions:** click **History** at the top right. The panel lists the open note's versions, newest first, and follows the note through renames and moves. Click one to see what changed in it: lines added are green, lines removed are red.
- **Restore a version:** select it and click **Restore this version**. What the note says now is saved as a version first, so restoring can itself be undone. Restoring is an ordinary save: if the note was changed somewhere else meanwhile, the app asks which to keep, as it does for any save.
- **Undo and redo whole versions:** **↶** and **↷** in the note's header (in Blocks and Preview), or **Ctrl+Z** and **Ctrl+Shift+Z** / **Ctrl+Y** when the note itself has the keyboard (not a field, a button or a menu, and with no dialog or History panel open), step the open note back and forward through its saved versions, one at a time. Each step is an ordinary save of that version, so a change made somewhere else in the meantime is never overwritten: you get the usual choice instead. If the note has changed since its newest version, the first step back saves it as a version first, so **↷** can come back to it. Any other change to the note starts again from there. They are greyed out while there is unsaved typing, and when history is off.
- **Bring back a deleted note:** the **Deleted notes** tab lists notes that were deleted (and aren't back), newest first. **Restore** puts the note back where it was, with its last saved text, and opens it.

![A note's versions, and what changed in one](images/history.png)

![Restoring a version asks first](images/history-restore.png)

![Deleted notes, ready to bring back](images/history-deleted.png)

**Where it is kept.** The history is a git repository in the app's own folder, `history.git`, never in your notes folder: the notes folder holds only your notes, and a sync program never sees git's files (it can corrupt a repository it syncs). Set `historyGitDir` in `config.json` to keep it elsewhere, but always outside the notes folder; the app refuses a place inside it. Left out of the history: folders and files whose names start with a dot (such as `.obsidian`), other programs' temporary files, files bigger than 50 MB (`historyMaxFileMB` in `config.json` changes that), anything a `.gitignore` file in your notebook lists, and folders that are git repositories of their own (a code project kept in the notebook, say). The History panel and a notice at the top say when something is left out, and why. A `.gitattributes` file in the notebook has no effect on the history, and git never runs a program for it. Versions name only the notes' paths in the notebook, and are saved as *Markdown Notebook*, never under your name.

**A backup in the cloud.** Set `historyBackupPath` to a file in a folder that is synced, such as `C:\Users\you\OneDrive\Notes-history.bundle`, and the app writes the whole history there as one file (a *git bundle*), at most once an hour after a change (`historyBackupMinutes` in `config.json` changes how often; a notebook that doesn't change writes none). It writes the file beside its place, checks it, and only then swaps it in, so a sync program never copies half of one. To look inside a backup: `git clone Notes-history.bundle restored-notes`.

**Turning it off on this computer.** At the bottom of the History panel, **Keep version history on this computer** turns it off or on again. The choice is remembered for this notebook on this computer (in `history-enabled.json`, in the app's own folder) and wins over `"history"` in `config.json`, which only says what a computer that was never asked does. Turning it off keeps the history saved so far: nothing is deleted, and turning it on again carries on from it. Notes still save and sync as before.

When the same notebook is open on two computers (a synced folder on a laptop and a desktop, say), each would keep a history of its own: two partial histories, both full of changes the other made. Keep it on one computer and turn it off on the others.

**Shared history.** The other computers can still see and restore versions, from the one history: set `historyShare` in `config.json` on every computer to a file inside the notebook, such as `".history/notebook.bundle"` (a path from the top of the notebook; a folder starting with a dot keeps it out of the tree). The computer that keeps the history writes the whole history there as one file (a *git bundle*), on the same schedule as the backup (`historyBackupMinutes`) and when its history is turned off, and whatever syncs the notes (OneDrive, Google Drive for desktop) carries it to the others. The app's own [Google Drive sync](#google-drive-sync) leaves out names starting with a dot, so with it use a folder without one, such as `"History/notebook.bundle"`. A computer with history turned off reads versions from it: the History panel says so, lists the versions and what changed, and restores them; it can't save versions itself. It copies the file into a private repository in its own folder (`history-shared.git`, never in the notebook) and reads that. It does that in the background, so the app never waits for it (the first time, the panel says it is reading and looks again a moment later), and now and then it clears out what older copies left in that repository. A file that arrives broken or half-synced is not used: the last good copy is, and the broken file is tried again only when it changes.

Because that file comes in from outside, it is checked before it is read (`git bundle verify`, and every object in it), it must be a plain file, not a link, and is copied with a size limit (2 GB) checked as it is read, and git reads it with none of your own git settings, no hooks, no filters and no other programs, and checks nothing out. Nothing in it can run a program or write anywhere but that private repository.

![With history off here, versions come from the history another computer shares](images/history-shared.png)

![Keep version history on this computer, at the bottom of the History panel](images/history-switch.png)

#### Versions from an older install

The app Markdown Notebook replaces kept its version history in a `.git` folder inside the notebook. Markdown Notebook doesn't use that folder as its history (a git folder's own settings can make git run programs, and one inside a synced notebook can come from anywhere), but it can bring its versions in, once:

- When the notebook has a `.git` folder whose versions aren't in the history yet, the History panel shows **Versions from an older install**. Click **Bring in the older versions**. The older versions are then listed with each note's own, after them (they are older), and can be compared and restored like any other.
- The `.git` folder is only read, and left as it was. Only its stored versions are copied, as files: never its settings, hooks, indexes or anything else, and no program in it is run. They go into a new, empty repository of the app's own, where git checks every one (a version holding a name git refuses, such as `.git`, stops the import and nothing is brought in), and from there into the history, kept apart from the app's own versions. An older history bigger than 2 GB is not brought in, nor one the disk hasn't room for.
- If the older install kept the history outside the notebook (its `historyGitDir`; the notebook then has a `.git` file instead of a folder), the panel says so. Bring it in from a terminal: `npm run history:import -- --from "C:\Users\you\old-history"`, with the folder that history is in. `--notebook <id>` does it for another notebook. Markdown Notebook's own history must have started for that notebook first (open it once with history on).
- The older versions are in the backup (`historyBackupPath`) with the rest of the history. A computer that reads the shared history (`historyShare`) lists only the app's own versions.

![The History panel offers an older install's versions](images/history-older.png)

![The older versions, after the app's own](images/history-older-versions.png)

### Export for AI tools

To ask an AI about your notes (a model you run yourself in [LM Studio](https://lmstudio.ai), say), the app can give them as one Markdown document: every note, oldest first by date, each under its title with its date, tags and path, and without its frontmatter. Notes in the [private folder](#private-notes) are never in it, nor are tool folders (names starting with a dot), the attachments folder, or files over 5 MB.

**From the command line**, in the folder Markdown Notebook is installed in (or a checkout, after `npm run build`):

```sh
npm run export -- --out notes-for-ai.md                     # every note, to a file
npm run export -- --from 2026-01-01 --to 2026-03-31 --tag garden
npm run export -- --folder Meetings --format json           # printed, as JSON
npm run export -- --notebook acme-co --out acme.md          # another notebook, by its id
```

Without npm, `node server/dist/export-cli.js` takes the same options. It uses the same `config.json` as the app (or the one `MARKDOWN_NOTEBOOK_CONFIG` names). Without `--out` it prints the document. Nothing is sent anywhere unless you add **`--send`**: then the document goes to LM Studio's server on this computer (`http://127.0.0.1:1234`), with `--prompt` as the question (a summary of themes and open questions by default) and `--model` naming the model, and the answer is printed. To send it to another address, give it after `--send` (`--send http://100.64.0.10:1234/v1/chat/completions`): the address is printed before anything is sent. At most 16 MB is sent; narrow a bigger export with `--from`, `--to`, `--tag` or `--folder`. `npm run export -- --help` lists every option.

**From the app's address:** `GET /api/export` gives the same document, with the same filters as query parameters (`?from=2026-01-01&to=2026-03-31&tag=garden&folder=Meetings&format=json`); JSON is `{ "markdown", "noteCount", "truncated" }`. For another notebook: `/api/notebooks/<id>/export`. It is written a note at a time (only the start of each note is read to choose it), and stops at 200 MB or 100,000 notes, saying so at its end.

### On a phone

On a narrow screen, such as a phone, the app rearranges itself so the note has the whole screen:

- **A bar at the top** holds **☰**, the name of the note in front, and **⌕** (Find or create a note), with History and Appearance beside them.
- **The sidebar is a drawer.** **☰**, or a swipe from the left edge of the screen, pulls it out over the note, whichever side it is on on a computer; a swipe to the left, a tap on the dimmed note beside it, or opening a note, a file or today's note puts it away. Making a folder or opening one leaves it out, so you can carry on.
- **Rows in the tree** are taller, for a finger, and each has **⋯** for its buttons, since there is no pointer to show them.
- **Round a notch:** installed as an app (see [Install as an app](#install-as-an-app)), the app keeps clear of the status bar, the notch and the home bar.
- **Panes** are stacked one above the other (see [Tabs and split panes](#tabs-and-split-panes)).

![A note on a phone](images/phone-note.png)

![The tree's drawer on a phone](images/phone-drawer.png)

### Install as an app

Markdown Notebook can be installed from the browser as an app of its own: it gets an icon in the Start menu, the Dock or the home screen, and opens in its own window without the browser's address bar and tabs. It is still the same app served by Markdown Notebook on your computer or server. Installing copies none of your notes to the device.

- **On a computer (Chrome or Edge):** open the app, then choose the **Install** icon at the right of the address bar, or **⋮ → Cast, save and share → Install page as app** (Edge: **⋯ → Apps → Install this site as an app**).
- **On Android (Chrome):** **⋮ → Add to Home screen → Install**.
- **On iPhone or iPad (Safari):** **Share → Add to Home Screen**.

The installed app has a **Find or create a note** shortcut: right-click its icon (on Windows or a Mac), or press and hold it (on Android), to open the app with [Find or create a note](#find-or-create-a-note) ready. The address `/?find=1` does the same in a browser.

Browsers offer this only for a secure address: `http://127.0.0.1:8870` on the computer running Markdown Notebook, or an `https://` address. Over plain `http://` to another device, such as a [Linux server](#linux-server) on Tailscale (`http://100.64.0.10:8870`), the app works the same but can't be installed. Give it an HTTPS address on your tailnet with `tailscale serve`, as [Running on a Linux server](server-setup.md#https-on-your-tailnet-to-install-the-app) explains.

The installed app keeps a copy of itself (its page, scripts and icons) so it opens quickly and gets updates as soon as the server has them. It never keeps notes, attachments or anything else from the notebook: those always come from Markdown Notebook. Without a connection to it, the app opens and says the server does not answer.

![The app's icon](../client/public/icons/icon-192.png)

### Google Drive sync

The app can keep a copy of each notebook in your Google Drive, each in its own folder that it makes there: `Markdown Notebook` for the notebook in `config.json`, and `Markdown Notebook - <name>` for each other one (`Markdown Notebook - Acme Co`). It is off until you turn it on, and uses an OAuth client you make in your own Google account, so your notes go straight from your computer to your Drive. The app asks only for access to the files it makes itself (`drive.file`), never the rest of your Drive, unless you turn on full access (below). [Setting up Google Drive sync](google-drive-setup.md) has the ten-minute setup.

- **Connect:** with `"drive": { "enabled": true }` in `config.json`, **◈** appears in the sidebar's tab row (pointing at it says how sync is going). Choose it, then **Connect…**. Google's sign-in page opens in a new tab: choose your account and allow access.
- **On this computer** Google then sends the browser back to the app, which finishes connecting by itself.
- **On a server** the browser ends on a page that can't be reached, at an address starting `http://127.0.0.1:`. Copy the whole address from the address bar, paste it into the box in the panel, and choose **Finish connecting**. The app accepts only that kind of address, from the sign-in it started.
- **From a terminal:** `npm run drive:connect` connects the same way without the app's page, and then checks the connection with one request to Google Drive (see [Or connect from a terminal](google-drive-setup.md#or-connect-from-a-terminal)).
- **Sign in again:** if Google stops accepting the app's sign-in (it was withdrawn, or the OAuth client is still in *Testing*, where sign-ins last seven days), the panel says *Google is refusing this connection* and offers **Sign in again**. It connects the same way as **Connect…** (on a server, paste the address back), for the same access and the same Google account as before (another account, or one Google didn't name, is refused: to change accounts, choose **Disconnect…**, then **Connect…**), without disconnecting first: each notebook keeps its Drive folder and what it had synced, and syncing carries on from where it stopped.

  ![The Google Drive panel when Google refuses the sign-in, with Sign in again](images/drive-reauth.png)

- **Disconnect…** forgets the app's access to your Drive, here and at Google. Your notes stay on the computer and in Drive.
- **Every notebook:** you connect once, for the whole app. Then every notebook syncs with its own Drive folder, and the panel shows the notebook that is open: its folder, its last sync, its conflicts, and the deletes it is waiting to ask about. Nothing in one notebook's folder ever reaches another's. A notebook keeps the Drive folder it first synced with when you rename it. Notebooks that have synced before keep syncing while the app runs, even when they aren't open; a new notebook starts syncing when it is first opened.

![The Google Drive panel of a second notebook, Acme Co, syncing with its own folder](images/drive-notebooks.png)

#### A folder you already have (full access)

To sync a notebook with a folder that is already in your Drive (in My Drive, shared with you, or a Computers backup from Google Drive for desktop), tick **Full access to my Google Drive** in the panel. The app explains what that allows, disconnects, and you connect again, allowing access to your whole Drive on Google's page. Then **Change folder…** opens the chooser for the notebook that is open:

- **Browse all** lists the folders at the top of My Drive and those shared with you; **›** opens a folder.
- **Search** finds folders by name anywhere, including a Computers backup, which no list shows. Each one says where it is.
- Choose a folder, and confirm. The first sync copies notes both ways and deletes nothing.

![Choosing a folder in the Google Drive panel](images/drive-folder-picker.png)

Untick it to go back to access to only what the app makes; each notebook then syncs with the folder the app made for it. Full access lets the app (and its saved sign-in) see, change and delete every file in your Drive, and lets anyone who can open the app see your folders' names. [Full access](google-drive-setup.md#full-access-optional) explains the trade-off and what Google shows when you connect. With `"scope": "full"` in the `drive` settings of `config.json`, the app asks for full access from the first sign-in.

![The Google Drive panel, waiting for the address to be pasted back](images/drive-paste.png)

**Read-only files:** a file someone shared with you to view only (with full access, in a folder you chose) still downloads, and Drive's changes keep coming down. Changes you make to it here stay on this computer; the panel names these files under **Read-only in Drive**, instead of trying to send them every time. If it changed on both sides, Drive's version is saved beside yours, on this computer only (it is never sent to Drive). Deleting one here brings it back, since Drive won't let it go. Renaming or moving one here is a new file to the sync: with your changes in it, it is uploaded under the new name (where you may add files), while the read-only original comes back under its old name.

![The Google Drive panel naming two files that are read-only in Drive](images/drive-read-only.png)

Once connected, the app syncs every minute and a few seconds after you save, also while no browser is open. A delete is copied only when the other side hasn't changed the note; renames and moves are followed both ways. Notes the sync removes here (because they went from Drive) go to the app's own trash outside the notebook for 30 days. If one sync would delete many files at once, either way, it waits and asks first (see below). Folders whose names start with a dot (`.git`, say), and anything in `drive.exclude`, never sync, with one exception: as in the original app, Obsidian's settings (`.obsidian/app.json`, `hotkeys.json`, `appearance.json` and the other `.json` files directly in `.obsidian`, up to 1 MB each) sync, so Obsidian opens the notebook the same way everywhere. Obsidian's plugins, CSS snippets and themes, the list of plugins turned on (`community-plugins.json`) and the open panes (`workspace.json`) never sync: plugins are programs, and a file put in the Drive folder must never become one that runs on your computer. Settings that changed on both sides keep Drive's version, and yours is kept beside it in `.obsidian`, on this computer only. [How sync behaves](google-drive-setup.md#how-sync-behaves) has the details.

#### The Google Drive panel

Point at **◈** in the sidebar's tab row to see how it is going: *synced*, *syncing…*, *sync failed*, or how many notes changed on both sides. It shows **◈!** when sync needs you. Choose it to open the panel:

- **Last synced** says when, and what that sync did (uploaded, downloaded, moved, deleted).
- **Sync now** syncs at once, instead of waiting for the next minute.
- **Changed on both sides** lists notes that were edited here and in Drive between two syncs. Nothing is lost: as in the original app, Drive's version keeps the note's name, and yours is saved beside it as `Note (conflict 2026-03-14 09-30).md` (and goes to Drive too). Each line links to both (**Your version** is the copy), so you can compare them, keep what you want, and delete the copy; the [⚠ conflicts list](#peer-sync) compares them side by side. If you were typing in the note at that moment, the sync leaves it until the next one.
- **Not synced** lists what the sync left out: files over the size limit (`drive.maxFileMB`), names a notebook can't hold, and Google Docs or Sheets in the Drive folder.
- **Waiting for you:** if one sync would delete many files at once (more than 20, or more than a tenth of the notebook), either here because they went from Drive, or in Drive because they went from here, nothing is deleted yet. The panel says how many and which, with **Keep them** (they are copied back to the side they went from) and **Allow**.
  ![The Google Drive panel asking before removing 24 files](images/drive-waiting.png)
- **Recently removed by Drive sync** lists notes the sync removed here, kept for 30 days in the app's own trash outside the notebook. **Restore** puts one back where it was.
- Names that can't be a file on both sides (a file and a folder with the same name) are skipped and listed under **Not synced**.
- If a sync fails (no network, Google busy), the panel says why. The app tries again by itself, waiting longer each time.

![The Google Drive panel: connected, the last sync, and a note that changed on both sides](images/drive-panel.png)

The panel shows only the account's address and the state of the sync. The sign-in itself (a refresh token) stays in the app's own state folder, outside the notes folder, readable only by you; it is never shown in the app or written to the log.

### Notebooks

A *notebook* is one folder of notes. The one in `config.json` (`notesRoot`) is your first; you can add more, say one for a **Garden Journal** and one for work at **Acme Co**, and switch between them. Each keeps its own folders, search, daily notes, attachments and version history, and nothing in one can reach the files of another.

- **Sizes:** under each notebook's name the menu shows how much room it takes on this computer: its files, and its version history apart (kept outside the notebook). They are measured in the background, at most once a minute, so a large notebook never slows the app; a count that stopped at 200,000 files and folders says "over".
- **Switch:** click the notebook's name at the top left and choose another. The page loads again with that notebook, after saving what you were writing. The address says which notebook is open (`?notebook=acme-co`), so a bookmark or a second tab can keep one open; opening the app without one brings back the notebook you used last.
- **Add one:** **New notebook…** in the same menu. Give it a name. Leave the folder empty and the app makes a new, empty folder for it, in its own folder (`%LOCALAPPDATA%\Markdown Notebook\notebooks` on Windows, `~/.local/state/markdown-notebook/notebooks` elsewhere). Or type the full path of a folder of notes you already have, on the computer that runs Markdown Notebook. Before anything is added, the app shows the folder's full path and asks you to confirm: the notebook can read and change every file in it.
- **Settings:** **Settings for …** sets, for the notebook that is open: whether this computer keeps its [version history](#history) (the same switch as **Keep version history on this computer** in the History panel; turning it off keeps the history saved so far), the folders for Today's notes, templates and attachments (folders inside the notebook, such as `Journal/Daily`; notes already made stay where they are), and what is **not synced**: paths or patterns, one a line (`Private/**`, `*.tmp`), never sent to Google Drive or your other computers. The app checks each one as it checks `config.json` at start, and keeps them in `notebooks.json` in its own folder (the history switch in `history-enabled.json`, per computer); they apply at once. Each notebook starts with the settings in `config.json`, including `config.json`'s own notebook.
- **A copy of a notebook on another server:** in **New notebook…**, open **Copy of a notebook on another server** and give that server's address and the notebook's id there. The app shows the address and asks before it adds anything, then keeps a full copy in a new folder in step with it, offline too. See [Peer sync](peer-sync.md#a-copy-in-the-app-on-a-laptop).
- **Rename:** **Rename…** changes only the name the app shows; the folder keeps its name.
- **Remove from the list:** **Remove … from the list…** forgets the notebook. Its folder, every note in it and its version history stay where they are, and you can add the folder again later. The notebook in `config.json` can't be removed; change `notesRoot` instead.

![Switching notebooks](images/notebooks.png)

![Adding a notebook from a folder you already have](images/notebook-new.png)

![The full path is shown before it is added](images/notebook-confirm.png)

![A notebook's settings](images/notebook-settings.png)

**Which folders can be added.** Adding a folder gives anyone who can open the app that folder, so the app is careful about which ones:

- It must be inside your home folder (`C:\Users\you`, `/home/you`), or inside a folder listed in `notebookRoots` in `config.json`, for example `"notebookRoots": ["C:\\Users\\you", "D:\\Notes"]`.
- **When the app can be reached from other computers** (`bind` has an address other than `127.0.0.1`, such as a Tailscale address), it adds an existing folder only if `notebookRoots` is set in `config.json` itself: the home-folder default doesn't count, as everyone who can reach the app would get the folder. New, empty notebooks can always be made.
- It must already exist, and be a real folder: not a shortcut, link or junction, and not reached through one.
- Not the whole home folder, a whole Documents, Downloads, Desktop or OneDrive folder (a folder inside one is fine), a system folder, the top of a drive, or a folder whose name starts with a dot.
- Not inside another notebook or holding one, and not inside or holding the app's own files (its program, settings or state).

The app keeps checking: if a notebook's folder is later replaced by a link, or moved, the notebook shows as missing and nothing in it is read or changed until the folder is back. The list shows where each notebook is as `~/…` (or just the folder's name); the full path is shown only while adding one.

**Where the list is kept.** In `notebooks.json` in the app's own folder (beside `history.git`), never in `config.json` or a notes folder. Each notebook's version history is in `notebook-state/<id>/history.git` there. Up to 20 notebooks; each one starts watching its folder only when it is first opened. With [Google Drive sync](#google-drive-sync) on, each notebook syncs with its own Drive folder, and keeps its records in `notebook-state/<id>/drive`. On a Linux server, see [More than one notebook](server-setup.md#more-than-one-notebook).

### The recommended layout

A notebook can be any folders you like. If you don't know where to start, the app suggests five, each for one kind of note. It is only a suggestion: nothing in the app needs it, and any folder works as before.

| Folder | What goes in it |
| --- | --- |
| `Atlas` | Knowledge: what you know and want to keep, such as `Atlas/Garden Journal/Spring planting.md` or `Atlas/Recipes/Tomato soup.md` |
| `Calendar` | Time: daily notes (`Calendar/2026-03-14.md`), and what was done when |
| `Efforts` | Things to do: projects and tasks, such as `Efforts/Acme Co kickoff.md` |
| `AIOS` | For AI: `AIOS/templates` (the note templates), instruction notes your AI reads, such as a `me.md` where you tell it what it may and may not edit, or `Daily brief.md` with how to write your morning brief, and skills it can use |
| `private` | Yours alone: AI tools never see it (see [Private notes](#private-notes)) |

**Why:** knowledge, time and plans are kept apart, so each stays easy to find, and everything meant for your AI is in one place. What an AI app may read or edit is up to you: say it in your AI's own instructions (the `me.md` in `AIOS`, say). The app doesn't restrict it beyond the `private` folder, which AI tools never see, as before.

- **A new notebook:** when **New notebook…** makes a new folder (or uses an empty one), the last step has **Use the recommended layout**, ticked. Leave it ticked and the notebook starts with the five folders, two starter templates in `AIOS/templates` (`Daily`, for daily notes, and `Effort`, for a project), daily notes in `Calendar` and templates from `AIOS/templates`. Untick it for an empty notebook.
- **The first time a notebook is empty** (the one the installer made, say), the app offers the same once: **Use the recommended layout**, then **Continue**. **Not now** doesn't ask again in this browser.
- **A notebook you already have:** **Add the recommended folders…** in the notebook menu lists the folders (and starter templates) it lacks, and adds them when you click **Add folders**. Nothing already there is moved, renamed or changed, a folder that is there in another letter case (`atlas`) counts, and the starter templates are added only when `AIOS/templates` is missing or empty. Its daily notes folder stays as it is: change it in its settings if you like. Templates come from `AIOS/templates` once it exists, unless the notebook has a `Templates` folder or a setting says otherwise.

![A new, empty notebook is offered the layout](images/layout-first-run.png)

![The folders and starter templates it makes](images/layout-tree.png)

![Adding the folders a notebook lacks](images/layout-add.png)

### Peer sync

Your laptops can keep a full copy of a notebook in step with your server over Tailscale, with no cloud in between, and keep working while they are offline: see [Peer sync](peer-sync.md) to set it up. In the app:

- **The dot** beside the notebook's name shows that other computers sync this notebook: green while one of them is connected, grey when none has been heard from for a couple of minutes. Open the notebook menu (the notebook's name) to see, under **This notebook**, which computers sync it, whether each is connected now, and when each last sent a change. On a laptop whose app holds a [copy of a notebook on the server](peer-sync.md#a-copy-in-the-app-on-a-laptop), the dot is that copy's sync instead: green in sync, blue syncing, orange while the server can't be reached; the menu says which server it syncs with, and when it last synced.
  ![The computers that sync this notebook](images/sync-devices.png)
- **Files only on another computer** (kinds the server lists but doesn't keep, such as CAD drawings) show dimmed in the folder tree, with the computer that has them. Clicking one opens a tab that says where it is, since it can't be opened here; its **Copy path** (and **⧉** on its row in the tree) copies its full path on that computer, for an AI session or a terminal there.
  ![A file kept only on another computer, opened from the tree](images/sync-file-away.png)
- **⚠ and a number** beside it appear when notes were changed on two computers before they synced, in the same lines, so they could not be merged. Both versions are kept: the note itself, and a *conflict copy* beside it, `Note (conflict 2026-03-14 0930 Robin laptop).md`. (Copies from [Google Drive sync](#google-drive-sync) are listed here too.)
- Choose **⚠** to see them. Choose one to compare it with the note side by side: lines in both are shown once (long unchanged stretches folded), and what differs is shown side by side. Then **Keep the current note** (the copy is deleted) or **Keep the conflict copy** (it replaces the note, then the copy is deleted). **Open note** and **Open copy** open either in a tab instead, to merge them by hand.
- Either choice is an ordinary change: the version you don't keep stays in [version history](#history), and every synced computer gets the result.

![Comparing a note with its conflict copy](images/sync-conflicts.png)

### Moving from an older install

Markdown Notebook replaces an earlier app that kept its notes the same way, as Markdown files in a folder. Point Markdown Notebook at that folder (`notesRoot` in `config.json`, or **New notebook…**) and the notes open as they are. What that app kept beside the notes comes along too:

- **Titles.** Notes the older app showed under a title, without a `title` property in the note, keep that title: it is read from the notebook's `migration-meta.json` (with the star, theme and tags kept there), wherever the tree, tabs, the note's header, search, Insights and the export show a title. A note's own properties always win, and the notes themselves are never rewritten. Renaming or moving a note keeps its title. The file itself is not listed among the notebook's files. See [Titles kept by an older install](note-format.md#titles-kept-by-an-older-install).

### AI apps (MCP server)

AI apps such as Claude Desktop and Claude Code can list, read, search and add to your notes through Markdown Notebook's MCP server, a separate program the AI app starts (`markdown-notebook-mcp`, installed with the app). It reads the notebook folder on this computer, or a folder in Google Drive. It never shows an AI app the [private folder](#private-notes), and writing can be limited to a few folders. With the [recommended layout](#the-recommended-layout), your AI's instructions live in `AIOS`. There is nothing to see in the app itself: [Using your notes from AI apps](mcp-server.md) says how to set it up.

### Read-only API for scripts

Besides the MCP server, a script or an AI tool on the same computer (or on your Tailscale network, if the app listens there) can ask the app a few questions over HTTP. These only read; nothing is changed. They answer for the notebook in `config.json`; for another notebook put `/api/notebooks/<id>` in place of `/api`. Like every request to the app, they are refused from a web page on another site, and from an address the app doesn't listen on. Paths are relative to the notebook, with `.md`. The [private folder](#private-notes) is left out: a link to a private note reads as a link to no note, and private notes are never named.

| Request | Answer |
|---|---|
| `GET /api/resolve?name=Soup%23Method` | Which note a wikilink target finds (`%23` is the `#` of `Soup#Method`), as the app does: `{ "target": "Soup", "heading": "Method", "path": "Recipes/Soup.md", "alternatives": ["Old/Soup.md"], "resolved": true, "ambiguous": true }`. `alternatives` are the other notes it could have meant; `path` is `null` when no note has that name. |
| `GET /api/resolve/suggest?q=sou&limit=5` | Notes for a half-typed `[[`, best first: `[{ "name": "Soup", "path": "Recipes/Soup.md", "unique": true }]`. `unique` is false when another note has the same name, so a link needs the path. Up to 20. |
| `GET /api/stats/recent?limit=20` | The notes changed last, newest first: `[{ "path", "name", "meta": { "title", "date", "theme", "tags", "starred" }, "mtime" }]`, from each note's properties (`date` also from a name such as `2026-03-14.md`). Up to 200; 20 when left out. Only the top of each note is read. |
| `GET /api/attachments` | Every file in the attachments folder with the notes that mention it: `{ "files": [{ "file": "seed-tray.svg", "path": "attachments/seed-tray.svg", "size": 2048, "referencedBy": ["Garden Journal/Seedlings.md"], "privateRefs": 0 }], "scanned": 42, "skipped": [], "privateSkipped": 0 }`. A file with an empty `referencedBy` and `privateRefs` of 0 is used by no note. Notes in the private folder count but are never named: `privateRefs` says how many use the file. Notes over 4 MB are not read; they are listed in `skipped` (private ones only counted, in `privateSkipped`). |

For a note's backlinks, `GET /api/backlinks?path=<note>` gives `[{ "path", "count", "snippet" }]`.

### Windows installer

The installer needs no administrator rights and bundles its own Node.js. It asks where your notes should live, and suggests choosing a folder inside OneDrive or Dropbox to have them in the cloud. It can start Markdown Notebook when you sign in, or, as an option for an administrator, run it as a [Windows service](install.md#as-a-windows-service) from start-up; the tray icon then shows whether the service is running. Updating keeps the folder you chose, and uninstalling never deletes your notes, settings or history. See [Installing](install.md).

### Mac app

The Mac app comes as a disk image: drag it to Applications. It bundles its own Node.js and runs on Apple silicon and Intel Macs. The first time it starts it asks where your notes should live (Documents/Notes, or a folder you choose, such as one inside iCloud Drive, Dropbox or OneDrive), then waits in the menu bar. Its menu opens the app and the notes folder, shows the address, stops or starts the server, shows the log, and turns **Start at login** on or off. It is not notarized by Apple, so macOS asks you to allow it the first time: [Installing](install.md#mac) says how, and how to check the download. It is built and tested automatically on GitHub's macOS machines, but hasn't been tried by hand on a real Mac yet. There is no picture of it here: a screenshot would have to come from a real Mac.

### Linux server

On an always-on Linux server, two scripts that come in the `.tar.gz` set it up and keep it current. `deploy/linux/install.sh` makes the folders, writes starter settings that listen only on the server itself and its Tailscale address, and installs a locked-down systemd service; it never changes settings you already have. `deploy/linux/update.sh` installs a newer (or older) release only if it matches the release's `SHA256SUMS`, checks that it starts, and goes back to the version before if it doesn't. See [Running on a Linux server](server-setup.md).
