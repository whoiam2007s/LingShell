# System screenshot, annotation and pinning

LingShell ships a built-in system screenshot tool: capture a region, the active window, the current display or all displays stitched together, with delayed capture, annotation, OCR, image export and pinned-on-top snapshots — no third-party snipping tool needed.

![System screenshot entry in the composer + menu](../assets/screenshot.png)

## How to start

- Composer **+** → **Add context** → **System screenshot** (or the default shortcut `Alt+Shift+A`); the same menu also offers **Capture after 3 / 5 / 10 seconds**, **All displays (stitched)** and **Annotate clipboard image**.
- Default shortcuts: system screenshot `Alt+Shift+A`, active window `Alt+Shift+W`, current display `Alt+Shift+F`; change them under **Settings → Keyboard shortcuts**, effective immediately.
- You can also start from the tray menu's **System screenshot** submenu, or search **screenshot** in the command palette (`Ctrl+K`).
- **Settings → General → System screenshot** toggles each outcome independently: add to the chat after confirming, auto-save to `~/.lingshell/screenshots/`, auto-copy to clipboard, hide the main window before capture.

## Selection and annotation

1. When the overlay appears, hovering highlights windows: click to pick a whole window or screen, or drag to select any region. Drag the handles to resize, drag inside to move, or drag empty space to select again.
2. The toolbar offers select, rectangle (rounded corners), ellipse, arrow, line, pen, text, mosaic, blur, magnifier, highlighter and numbering; adjust color, stroke width, font size and weight, alignment, fill and layer order; undo / redo, copy / paste annotations and pick colors.
3. Press Enter or **Confirm** to export the annotated PNG / JPG / WebP (quality, rounded corners, shadow, watermark); press Esc or **Cancel** to discard.
4. **OCR** on the selection recognizes text and lets you copy it, insert it into the composer or attach it as a text attachment; **Pin** puts the selection in an always-on-top window (draggable, Esc / × closes, size capped at half the display width and height).
5. Wheel zoom, Space or middle-button pan, double-click text to re-edit, arrow keys to nudge, Shift multi-select and Delete; the overlay covers the whole display including the taskbar and handles multiple displays with different scaling.

## Image preview and local images

- Click an image in the chat to open the viewer: wheel zooms around the cursor; the top bar has **−**, **+**, **Fit**, **1:1** and the current percentage; double-click toggles fit / 1:1, drag to pan when zoomed, use ← → or the side arrows to switch between images, Esc / × to close.
- The top bar also has **Copy image to clipboard**, **Download locally** and **Annotate image** (opens the same annotation overlay); `Ctrl+C` copies the current image, and the same actions work in the file panel's image preview.
- Markdown images in AI replies support local paths (absolute, `file://`, relative to the session working folder, `~`) and external URLs; a failed local read shows the reason instead of a broken image, and clicking a local image opens the file preview.

## Notes

- What happens after confirming follows the settings: add to the current composer, save to the screenshots folder, copy to the clipboard — each can be toggled independently.
- OCR uses built-in system capabilities: Windows OCR on Windows (install the matching language pack), Vision on macOS, and tesseract on Linux (install it yourself). If unavailable you get a message; screenshots still work.
- **Redact before sending to the model** applies to text only — images are sent as-is, so mask sensitive screenshots yourself first.

## Related

- [AI chat & execution](ai-chat.md) · [Projects, project memory and progress](projects.md) · [Security & settings](security.md) · [Files & transfer](files.md)
