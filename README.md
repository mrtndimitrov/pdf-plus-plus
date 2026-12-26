# PDF++

A free PDF editor for Windows. No account needed, and your PDFs stay on your PC.

### [⬇ Download PDF++](https://github.com/mrtndimitrov/pdf-plus-plus/releases/latest)

![PDF++ with a PDF open: its pages at the left, the page in the middle](docs/images/pages.png)

## What it does

- **Pages:** combine PDFs, add pictures or blank pages, and rotate, reorder or delete pages.
- **Text:** change the PDF's own text, a line at a time, or add new text.
- **Marking up:** highlight, draw, sign, add pictures, or cover something with a box.
- **Find and replace,** copy text, and print.
- **Read aloud and summaries** (optional): these use an outside service, with your own key or sign-in. Everything else works without one.

![Find marks every match on the page](docs/images/find.png)

![The dark theme](docs/images/dark.png)

## Install

You need Windows 10 or 11, 64-bit. On the [download page](https://github.com/mrtndimitrov/pdf-plus-plus/releases/latest), under **Assets**, pick one:

- **Setup**: installs PDF++ for you only, so no admin rights are needed.
- **portable**: one file that runs without installing.

**Windows may say "Windows protected your PC".** PDF++ isn't code-signed, so Windows doesn't know who made it. If you downloaded it from this page, click **More info**, then **Run anyway**. The release notes list each file's SHA-256 if you want to check your download.

**Updates:** PDF++ says in its status bar when a new version is out. Download it and install it over the old one; your settings stay. You can turn this off under **Help > Check Automatically**.

## Good to know

- A changed line gets the closest of PDF++'s fonts, and the lines after it don't move.
- **Cover** hides text but doesn't remove it from the file. To remove something for good, delete the page.
- Scanned pages are pictures: their text can't be searched, read aloud or summarized.
- Forms can't be filled in, and password-protected PDFs don't open.

## Privacy

PDF++ works on your PC and doesn't upload your PDFs. There are two exceptions, only when you use them: **Read aloud** and **Summarize** send the document's text to the service you chose in their settings. Once a day PDF++ also asks GitHub whether there is a new version, without sending anything about you or your documents. Your keys are stored encrypted on your PC.

## Problems and ideas

Tell us under [Issues](https://github.com/mrtndimitrov/pdf-plus-plus/issues). Issues are public, so please don't attach private PDFs.

## More

- [The full guide](docs/guide.md): every feature, the settings, how it works inside, and how to run and build it from the source.
- The source is free to use and change under the [ISC licence](LICENSE).
