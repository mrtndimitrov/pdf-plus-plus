# PDF++

PDF++ is a PDF editor for Windows, a sibling of md++. Open a PDF, or start a new one, and:

- **combine** it with other PDFs, and add pictures as pages or blank pages;
- **rotate, reorder, duplicate and delete** pages, and save some of them as a PDF of their own;
- **change the PDF's own text**, a line at a time: the old words are taken out of the file, not just hidden;
- **add** text (Cyrillic too), pictures, highlights, white cover boxes and drawings or signatures to its pages;
- **find and replace** its words, **select and copy** them, and **print** it;
- have it **read aloud**, or **summarized** by ChatGPT, Claude or your own vLLM server.

Everything can be undone until you save. PDF++ works on your PC only, with two exceptions, both only when you ask for them: **Read aloud** and **Summarize** send the document's text to the service you choose in their settings. Once a day it also asks GitHub whether there is a new version (see [Updates](#updates)).

Contents:

1. [Run and build](#1-run-and-build)
2. [Using PDF++](#2-using-pdf)
3. [Read aloud](#3-read-aloud)
4. [Summaries](#4-summaries)
5. [What it doesn't do (yet)](#5-what-it-doesnt-do-yet)
6. [Project layout](#6-project-layout)
7. [Troubleshooting](#7-troubleshooting)

---

## 1. Run and build

### What you need

- Windows 10 or 11, 64-bit.
- [Node.js](https://nodejs.org/) 22 or newer.

Install the packages once, in the project folder:

```powershell
cd pdf-plus-plus
npm install
```

### Run from the source

```powershell
npm start                       # the start screen
npm start -- report.pdf         # with one or more PDFs open
```

Only one PDF++ window runs at a time. A PDF opened while it's running opens as a new tab in that window.

### Build the Windows app

```powershell
npm run dist
```

It takes a minute or two. The first build also downloads Anthropic's `ant`, for the Claude sign-in, into `vendor\ant` (`npm run ant` does only that), so it needs the internet. The results are in `dist\`:

| File | What it is |
|---|---|
| `PDF++ Setup 1.2.0.exe` | The installer. It installs for the current Windows user only, so no admin rights are needed. You can pick the folder. It adds Start menu and desktop shortcuts and offers PDF++ under **Open with** for PDF files (it doesn't take over your default PDF viewer). |
| `PDF++ 1.2.0 portable.exe` | One file that runs without installing, for example from a USB stick. |
| `win-unpacked\PDF++.exe` | The app unpacked, for a quick try. |

The builds aren't code-signed. The first time, Windows may say **"Windows protected your PC"**: click **More info**, then **Run anyway**.

To build a new version, raise `"version"` in `package.json` first. The file names follow it.

### Tests and the icon

```powershell
npm test            # builds and edits PDFs with the saving code and reads them back with pdf.js; checks how a page's text is put together
npm run icon        # redraws build\icon.ico, build\icon.png and build\icon-sheet.png from scripts\icon\draw.html
```

### Where the settings are kept

`%APPDATA%\PDF++`: the theme, the zoom, whether the thumbnails show, the look of new text, highlights and drawings, and

- `session.json`: the open files and Recently Closed;
- `read-aloud.json` and `summary.json`: the settings of Read aloud and of summaries;
- `summaries.json`: each document's last summary and instructions;
- `chatgpt-account.json`: the ChatGPT sign-in;
- `update.json`: when it last looked for a new version, and which one you skipped.

Keys and the sign-in are encrypted for the current Windows user. PDF++ and md++ keep their settings apart: enter the keys in each.

---

## 2. Using PDF++

### Opening and saving

- Open PDFs with the toolbar, **File > Open…**, by dropping them onto the window, or with **Open with > PDF++** in Explorer. Each opens in its own tab.
- **New** starts an empty PDF: add PDFs, pictures or a blank page to it.
- **Save** (Ctrl+S) writes the PDF back to its file; **Save As** (Ctrl+Shift+S) to another one. Until then your file isn't touched.
- **Unsaved changes are never lost without asking:** closing a tab, all tabs or the window asks **Save**, **Don't Save** or **Cancel**. A dot on a tab means it has unsaved changes.
- **Undo** (Ctrl+Z) and **Redo** (Ctrl+Y) cover every change: pages, text, pictures, all of it.
- **The next time you start PDF++**, the files that were open come back in their tabs. **File > Recently Closed** has the ones you closed; **Ctrl+Shift+T** opens the last one again.
- **Right-click a tab** to close it, the others, those to its left or right, the saved ones or all. Two files with the same name show their folder on the tab.
- **Changed by another program:** PDF++ notices within a second, and asks whether to load the new version (Undo goes back). If the file is deleted or moved, its tab counts as unsaved, so you can save it again.
- **Print** (Ctrl+P): the pages as they are now, saved or not. Wide pages are turned to fill the sheet.

### Pages

The thumbnails at the left show every page. Click one to go to it; Ctrl+click and Shift+click pick several. **F4** or the button at the top right hides them.

- **Reorder:** drag thumbnails up or down. **Alt+Up** / **Alt+Down** move the picked pages too.
- **Rotate:** the arrows in the tool strip, **Ctrl+L** / **Ctrl+R**, or right-click.
- **Delete:** the bin button, **Delete** in the thumbnails, or right-click. Deleted pages are really removed from the saved file, not just hidden.
- **Combine:** **Add a PDF** (the page with a +) puts another PDF's pages after the picked page (at the end if none is picked). Or drop PDFs between the thumbnails.
- **Pictures as pages:** each picture becomes a page of its own shape (the longer side as long as A4). JPEG, PNG, GIF, WebP and BMP. Photos taken sideways are stored upright.
- **Blank page:** the size of the page before it.
- **Save some pages as a PDF:** pick them, then **File > Save Selected Pages As…** or right-click. The open document stays as it is.
- Right-click thumbnails for all of these.

Whatever is done to a page acts on the picked pages, or on the page you are looking at when none is picked.

### Changing the PDF's own text

Pick **Edit text** (key **E**). Pointing at a line of the PDF's text outlines it; click it, and it becomes a box with its words, where they were, in a font, size, weight and colour close to the original. Change the words; **Esc** or a click elsewhere finishes.

- **Saving replaces the line:** its old words are taken out of the PDF and yours are written in their place. Everything else on the page stays exactly where it was.
- **One line at a time.** A longer line doesn't push the next lines down: shorten it, or edit the next line too.
- **Delete a line:** empty its box. **Leave it as it was:** click it and click away; nothing changes.
- **The font** is the closest of PDF++'s three (Sans, Serif, Mono, in bold and italic too), not the PDF's own; the strip shows which, and can change it.
- **Some lines can only be covered**, and the status bar says so when you click them: text inside a picture or graphic, the words of a scanned page, a font PDF++ can't read, or text drawn together with other text. Your words then go over the old ones on a box of the page's colour, and the old words stay in the file underneath (like **Cover**).
- Undo (Ctrl+Z) takes back any of it.

### Adding to pages

Pick a tool in the tool strip, then use it on a page. **Esc** goes back to **Select**.

| Tool | Key | How |
|---|---|---|
| **Select** | V | Click something you added to select it. Drag to move it, drag its corners to resize it (pictures and drawings keep their shape; Shift keeps a box's shape). Arrow keys nudge it, Delete removes it. Double-click text to change it. |
| **Add text** | T | Click where the text goes and type. Enter starts a new line. Esc or a click elsewhere finishes. Font (Sans, Serif, Mono), size, bold, italic and colour are in the strip. Cyrillic works in every font. |
| **Picture** | | Choose a picture: it goes in the middle of the page in view. Or drop pictures onto a page, or paste one (Ctrl+V). |
| **Highlight** | H | Drag over the text to mark it, in yellow, green, pink or blue. |
| **Cover** | B | Drag a white (or black) box over something to hide it. |
| **Draw** | D | Draw with the mouse or a pen: for signatures, ticks, circles. |

With something selected, the strip shows its look: change the colour, font or size, and it changes. New items take the look you chose last.

**About Cover:** a box hides what is under it on the page and when printed, but the text under it is still in the file and can be copied out of it. To get rid of something for good, delete the page, or remove it at the source.

### Finding, replacing and copying text

- **Find** (Ctrl+F) marks every match. **Enter** or **F3** goes to the next one, **Shift+Enter** or **Shift+F3** to the previous; **Esc** closes it. The buttons in the field match case (**Aa**), whole words (**ab**) and regular expressions (**.\***). Words that run over the end of a line, or are cut by a hyphen there, are found too.
- **Replace** (Ctrl+H): **Replace** changes the match it is on and goes to the next, **Replace All** (Ctrl+Alt+Enter) changes them all, as one step for Undo. It works like **Edit text**, with the same limits: the whole line gets the closest of PDF++'s fonts, the next lines don't move, and some lines can only be covered (the status bar says how many). Text set sideways in the PDF can be found but not replaced.
- **Select text** with the Select tool: drag over it, double-click a word or triple-click a line; **Shift+click** stretches the selection, over many pages if need be. **Ctrl+C** copies it. A plain click still selects the page. **Ctrl+A** selects pages; for the text, right-click a page and choose **Select All Text**.
- **Right-click a page** for these, to edit the line, and to read or summarize from there.
- A scanned page is a picture: it has no text to find, copy, read or summarize.

### Updates

- When there is a newer PDF++, the status bar says so. **Get it** opens the download page in your browser; **Skip** hides that version for good. Close PDF++ and install the new version over the old one: your settings stay.
- PDF++ asks GitHub at most once a day. It sends nothing about you, your documents or the version you have, and downloads nothing by itself.
- **Help > Check for Updates…** asks now. **Help > Check Automatically** turns the daily check on or off.

### Zoom and theme

- The magnifiers zoom from 25% to 400%; **Ctrl+Plus**, **Ctrl+Minus**, **Ctrl+wheel**. Click the percentage for 100%, the arrows for **Fit Width** (Ctrl+9). Documents you open later start at the zoom you chose last.
- The moon/sun button switches dark and light; **View > Theme** chooses outright. The pages stay white: they are the document.

---

## 3. Read aloud

### Reading

- The speaker button (Ctrl+Shift+U) reads the active document. If you select text on the pages or in the summary panel, it reads only the selection. Press the button again to stop.
- A summary has its own **Read aloud** button (see [Summaries](#4-summaries)).
- **Read from Here** (right-click a word on a page) reads from that word to the end. During a reading it jumps to the new place. The same menu has **Read Selection Aloud** when text is selected, and **Pause**, **Resume** and **Stop** while reading.
- The dropdown next to it sets the speed, from 0.5× to 2×.
- While it reads, the paragraph being read is tinted and the pages scroll along. Both can be turned off in the settings.
- Page numbers, footnote marks, and headers and footers that repeat on three pages or more are left out. The text is read in the order the PDF draws it, which is nearly always the reading order; in an unusual layout it can differ.

**Privacy:** the text you read aloud is sent to the service you choose below. Nothing else leaves the computer.

### Settings

Open **File > Read Aloud Settings** or the sliders button next to the speed. Under **Read with**, choose one of the four services and fill in its section:

| Service | What to enter | Where to get it |
|---|---|---|
| **e-Prosveta TTS service** | **Key** | A client key from **APIsAccess** (`https://access.e-prosveta.bg`). An admin creates the client there, ticks the service `tts` for it and gets the key, which APIsAccess shows only once. The addresses are built in: PDF++ exchanges the key for a token at APIsAccess and reads at `https://tts.e-prosveta.bg`. You can also name the language of text in Latin and Cyrillic letters, so the service doesn't have to guess it, and choose the AI it asks about short texts and Bulgarian stress (from those the key may use). |
| **Microsoft Azure Speech** | **Key** and **Region**, for example `swedencentral` | The Speech resource's **Keys and Endpoint** page in the Azure portal. |
| **Google Cloud Text-to-Speech** | **API key** | A Google Cloud project with the Text-to-Speech API turned on: **APIs & Services > Credentials > Create credentials > API key**. |
| **ElevenLabs** | **API key** | The **API Keys** page of your account on elevenlabs.io. |

- **Voices:** for Azure, Google and ElevenLabs, the voice lists fill in once the key works. Each has a sensible default, so you can leave them as they are.
- **Check again:** this button at the bottom tests the chosen service and says what's wrong, if anything. For the e-Prosveta service it shows the client's name and how many characters it has had read this month (of its limit, if it has one).
- **Keys:** they are stored encrypted (see [Where the settings are kept](#where-the-settings-are-kept)).

### The e-Prosveta service and APIsAccess

The e-Prosveta service runs at `https://tts.e-prosveta.bg`, and **APIsAccess** decides who may use it, as for every e-Prosveta service. PDF++ sends the key only to APIsAccess. It gets back a token valid for 15 minutes, keeps it in memory, and sends that to the service. It fetches a new one a minute before the old one ends, or at once if the service turns the token down.

What a key may do is set in APIsAccess: which AIs it may ask, whether it may have languages other than Bulgarian read (without that, every text is read as Bulgarian), and a monthly limit. A change there reaches PDF++ with the next token, at the latest 15 minutes later; **Check again** fetches a new one at once. The requests are in the client's log in APIsAccess, without the texts.

---

## 4. Summaries

### Summarizing

- The **Summarize** button (after the read-aloud settings), **File > Summarize** or Ctrl+Shift+M summarizes the active document in a panel at the right. If text is selected on the pages, it summarizes only the selection. The right-click menu has **Summarize Selection** or **Summarize Document**.
- The summary shows as it's written. Press the button again to stop: what came so far stays on show.
- Under the summary, the panel names the model that wrote it and when, and has:
  - **Summarize again:** always asks the model again: for the document as it is now, or for the same passage;
  - **Read aloud:** reads the summary with the voice and speed of [Read aloud](#3-read-aloud), or only the part of it you've selected. It tints what it reads and scrolls along. Press it again (**Stop reading**) to stop. Right-click a word in the summary for **Read from Here**;
  - **Copy:** the summary as Markdown;
  - **New tab:** the summary laid out as a new PDF, headed "Summary of …".
- A new summary, or closing the panel, stops the reading of the old one. Closing the document's tab doesn't.
- **Each tab its own:** the panel shows the active tab's summary. Click another tab and the panel shows that document's last summary, or "Not summarized yet." Its instructions come with it. A summary being written keeps going in its own tab while you look at another, and several can be written at once.
- **Kept:** PDF++ keeps each document's last complete summary (see [What PDF++ keeps](#what-pdf-keeps)). It's there when you open the document again, even after a restart.
- **Up to date?** **Summarize** shows the kept summary, without asking the model, when asking again would ask the same thing: the same text, the same Summary Settings (service, model, prompt, length, language) and the same instructions. Otherwise it asks. The status line says when a kept summary is out of date: "The document has changed since." or "Made with other settings or instructions." **Summarize again** always asks.
- **Width:** drag the panel's left edge. Double-click it to go back to the usual width. With the edge focused (Tab), the arrow keys move it (Shift: further), and Enter resets it. PDF++ remembers the width. The panel is at least 260 px wide and leaves the document at least 360 px.
- The sliders button in the panel opens the settings. **×** closes the panel, and stops the summaries being written; the kept ones stay. Closed, the panel stays closed when you switch tabs.
- Links in a summary open in the browser.
- In a window narrower than 800 px the panel covers the document and can't be resized, and the button isn't on the toolbar: use Ctrl+Shift+M or the menu.

### Instructions for a document

Each document can have its own instructions for its summaries, such as "Focus on the decisions and who owns them", "Use a table for the dates" or "Write it for a newcomer".

- **Where:** **Instructions for this document**, under the panel's title. Click it to unfold the field. Folded, the line shows the instructions as far as they fit. **File > Summary Instructions…** opens the panel at the active document's instructions, before any summary of it.
- **When they apply:** PDF++ sends them with every summary of that document, and of passages selected in it. Where they differ from Summary Settings (length, language), the instructions win. The status line under the summary then says "with this document's instructions".
- **Trying a change:** edit the field and press **Summarize again**, or Ctrl+Enter in the field.
- **Which document:** the active tab's. Switching tabs shows the other document's instructions.
- **How they're kept:** PDF++ saves them as you type, with the document's summary (up to 2,000 characters). Clearing the field forgets them.

### What PDF++ keeps

- **What:** for each document, its instructions and its last complete summary, with the model, the time, and whether it was of the whole document or of a passage. A passage up to 50,000 characters is kept too, so that **Summarize again** can summarize it again.
- **Where:** in `summaries.json` in PDF++'s settings folder (see [Where the settings are kept](#where-the-settings-are-kept)), by the file's path. The document itself is never changed.
- **How many:** the 200 files changed most recently. Older ones are forgotten.
- **Not kept:** a summary stopped part way, or one that failed. The last complete one stays.
- **New and renamed documents:** a new document's summary and instructions stay with its tab, and are kept once you save it. **Save As** takes them to the new name. If you move or rename a file outside PDF++, they stay behind.

**Privacy:** the text you summarize is sent to the service you choose below, with the document's instructions if it has any, nothing else. With a vLLM server it goes only to that server.

### Settings

Open **File > Summary Settings** or the sliders button in the panel. Under **Summarize with**, choose one of three, then how to pay for it:

| Service | Pay with | What to do |
|---|---|---|
| **ChatGPT** | **My ChatGPT plan (sign in)** | Click **Continue with ChatGPT**. The browser opens: sign in to ChatGPT and allow PDF++. Summaries then count towards your plan's usage, with no API charges. This needs a plan that allows it (Plus or Pro; a work or school workspace may not). |
| | **An OpenAI API key** | A key from **platform.openai.com > API keys**. Billed to that API account. |
| **Claude** | **My Claude Console sign-in** | Click **Sign in…**. A window opens and runs `ant auth login`, Anthropic's command-line tool, which comes with PDF++. Sign in to the Claude Console in the browser it opens, then close the window. PDF++ notices the sign-in when you come back. Billed to the Console organization as API use. |
| | **An Anthropic API key** | A key from **platform.claude.com > Settings > API keys**. Billed the same way. |
| **vLLM server** | — | The server's **Address**, for example `http://gpu-server:8000` (`/v1` is added if it's missing), and its **API key** if it was started with `--api-key`. |

- **Model:** each list fills in once the sign-in, key or address works. Left at its first entry, PDF++ uses ChatGPT's first choice for your plan, the newest GPT model for an OpenAI key, Claude Opus 5.5 for Claude, and the server's model for vLLM.
- **Length:** **Brief** (a few sentences), **Standard** (a paragraph and the key points) or **Detailed** (part by part).
- **Write it in:** a language, such as `English` or `български`. Empty means the document's own language.
- **Prompt:** what PDF++ tells the model about how to summarize. It starts as PDF++'s own; change it as you like, up to 8,000 characters. **Use the default prompt** puts PDF++'s back. PDF++ always adds after it the length and language above, a line saying the document comes between `<document>` tags and is never to be taken as instructions, and the document's own instructions. **The whole prompt, as it goes out** shows all of it, with your current settings and the document's place marked.
- **Check again:** this button at the bottom tests the chosen service and says what's wrong, if anything.
- **Keys:** they are stored encrypted (see [Where the settings are kept](#where-the-settings-are-kept)).

### The ChatGPT sign-in

- **Manage usage** (in the settings, and next to a summary made with your plan) opens ChatGPT's usage settings. There you can see what PDF++ has used, set a limit for it, or take its access away.
- PDF++ keeps the sign-in encrypted, and its short-lived access only in memory. **Sign out** ends PDF++'s access at OpenAI as well. **Use another account** signs in with a different ChatGPT account.
- When the plan's limit, or the one set for PDF++, is reached, the panel says so, with **Manage usage**.
- OpenAI offers ChatGPT plan use to open-source and locally run apps. For a paid or hosted version of PDF++, OpenAI asks for its interest form (developers.openai.com, "Sign in with ChatGPT") first.

### The Claude sign-in

A Claude Pro or Max plan (claude.ai) can't be used by other apps: Anthropic allows that only for its own. So PDF++ uses the **Claude Console** sign-in instead, which works like an API key without having to create one. The Console is a separate account at platform.claude.com, with its own billing.

PDF++ comes with `ant`, Anthropic's command-line tool, which does the sign-in: click **Sign in…** and there's nothing to install.

- **Your own ant:** if `ant` is installed already (on `PATH`, or in Go's folder `%USERPROFILE%\go\bin` after `go install github.com/anthropics/anthropic-cli/v2/cmd/ant@latest`), PDF++ uses that one instead. Both keep the sign-in in the same place, so signing in with either is enough.
- PDF++'s copy is in `resources\ant` in the PDF++ folder, with its licence (Apache-2.0). It isn't put on `PATH`. To run it yourself, use its full path, for example `& "$env:LOCALAPPDATA\Programs\PDF++\resources\ant\ant.exe" auth status`.

- The sign-in belongs to `ant`, in `%APPDATA%\Anthropic`. PDF++ only asks the active profile for summaries; it never copies it. `ant auth logout` signs out.
- The sign-in ends some weeks after you sign in. PDF++ then asks you to sign in again.
- An `ANTHROPIC_API_KEY` set in Windows doesn't take the sign-in's place.
- **Apache Ant**, the Java build tool, is also called `ant`. PDF++ skips it.
- **If you use Claude Code on this PC:** Claude Code can use the same Console sign-in. If Claude Code warns that its own `/login` is expiring or has ended, run `/login` there first. Otherwise Claude Code may switch to this sign-in without asking and bill the Console organization.

### Claude's models

PDF++ asks Claude Opus 5.5 with medium effort, up to 64,000 tokens of output. For the models that offer it (Opus 5 and 5.5, Sonnet 5.5, Fable 5.1 and 5.2), it also turns on Anthropic's fallback: if the model declines the request, Anthropic runs it again on another model within the same request, and the panel starts again with that model's summary. Only if every model declines does the panel say Claude declined. A summary that ends at the length limit says so.

### A vLLM server

Any server with an OpenAI-compatible API (`/v1/models` and `/v1/chat/completions`) works, for example `vllm serve Qwen/Qwen3-8B`. If the model writes out its reasoning first (`<think>…</think>`), PDF++ leaves that out of the summary. The server's context length limits how long a document can be: for a longer one, select a part and summarize that.

---

## 5. What it doesn't do (yet)

- **Rewrap paragraphs.** Edit text works a line at a time; following lines don't move.
- **Edit text in scanned pages** (they are pictures): it is covered instead.
- **Password-protected PDFs** don't open, and PDFs protected against changes open but can't be saved.
- **Fill in forms.** Forms show as they are and stay working in the saved file, but can't be filled here.
- **Read words in pictures** (OCR): scanned pages can't be searched, read aloud or summarized.
- Links and bookmarks that pointed to a deleted page stop pointing anywhere.

---

## 6. Project layout

```
pdf/
├── package.json            Electron, pdf.js, pdf-lib, fontkit; the build settings
├── src/
│   ├── main.js             window, menus, files and dialogs, the theme
│   ├── preload.js          the bridge between the page and main.js
│   ├── tts.js              Read aloud: its settings file, encrypted keys
│   ├── summarize.js        summaries: settings, the three services, prompts
│   ├── summary-store.js    each document's last summary and instructions
│   ├── chatgpt-account.js  Sign in with ChatGPT
│   ├── update.js           looks for a newer version
│   ├── shared/
│   │   ├── assemble.js     builds the saved PDF (pdf-lib), and the page geometry
│   │   ├── pagetext.js     a page's text as it is now: paragraphs, places, what is read
│   │   ├── read-aloud.js   the four reading services
│   │   └── textedit.js     reads a page's drawing instructions: finds a line of text, takes it out
│   └── renderer/
│       ├── index.html      the window's page
│       ├── styles.css      its look, light and dark
│       ├── app.js          tabs, commands, keys, opening and saving
│       ├── doc.js          a document: its pages, what was added, undo
│       ├── viewer.js       the pages in the middle and the tools
│       ├── items.js        what was added to a page, drawn over it
│       ├── thumbs.js       the thumbnails
│       ├── ui.js           what the modules share
│       ├── text.js         the pages' text, read once and kept
│       ├── selection.js    selecting text on the pages
│       ├── find.js         Find and Replace
│       ├── reading.js      Read aloud and its settings
│       ├── summary.js      the summary panel and its settings
│       ├── layout.js       a summary laid out as a new PDF
│       ├── print.js        the pages for the printer
│       └── render.js       drawing pages (pdf.js) and preparing pictures
├── test/                   the saving and text-editing code, checked with pdf.js (npm test)
├── scripts/icon/           draws the icon
├── scripts/fetch-ant.mjs   fetches Anthropic's ant (npm run ant)
├── vendor/ant/             that ant.exe and its licence
└── build/                  the icon files
```

How saving works: the opened PDF is loaded with pdf-lib, its pages are put in the new order (pages from other PDFs copied in), edited lines of text are taken out of their pages, what was added is drawn onto them (text with the font embedded), and everything no longer used, deleted pages and old lines included, is dropped before writing. The opened file's title, bookmarks and forms are kept.

How a line is taken out: textedit.js reads the page's drawing instructions, follows the text position through them (with each letter's width from the font), and finds the instructions that draw the line pdf.js shows there. Each becomes an invisible move of the same length, so whatever is drawn after it stays in place. If the line's instructions can't be told apart from other text, or the font's widths can't be read, the line is covered instead.

---

## 7. Troubleshooting

| Problem | What to do |
|---|---|
| "Windows protected your PC" when starting the installer or portable exe | **More info > Run anyway**. The app isn't code-signed. |
| "…is open in another program or is read-only" on saving | The PDF is open in another program (Acrobat, a browser) that locks it. Close it there, or **Save As** under another name. |
| "…is protected with a password or permissions" on saving | The PDF's owner doesn't allow changes. PDF++ can show it but not save it. |
| Text added in Serif or Mono can't be saved: "font could not be found" | Those fonts are Windows' Times New Roman and Courier New. Use Sans, which comes with PDF++. |
