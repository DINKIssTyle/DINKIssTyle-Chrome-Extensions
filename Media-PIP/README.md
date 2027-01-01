# Media PiP

Pop out video players from Netflix, Disney+, YouTube, and other streaming sites into an **always-on-top Document Picture-in-Picture window** with **subtitles and player controls intact**.

## Key Features
- **Document PiP (DOM Moving)**: Moves the entire player container instead of detaching only the `<video>` element, preserving HTML subtitles and DRM playback on Netflix, Disney+, YouTube, and more.
- **Multiple Ways to Launch**:
  - Click the **floating PiP button** on the top-right corner when hovering over a video
  - Press **`Alt + P`** (`Option + P` on macOS) directly on the page
  - Right-click on the page/video → **`Open in Media PiP`**
  - Click the **extension toolbar popup**
- **PiP Mini Top Bar & Shortcuts**:
  - Hover near the top edge of the PiP window for Play/Pause, `-10s`, `+10s`, Mute, and `Return to Tab`
  - Keyboard shortcuts inside PiP: `Space`/`K` (Play/Pause), `←`/`→` (-5s/+5s), `↑`/`↓` (Volume), `M` (Mute), `Esc` or `Alt+P` (Return to tab)
- **Window Size Presets & Memory**: Small (480p), Medium (640p), Large (800p), or Remember Last Size
- **Clean Restoration**: Closing the PiP window safely restores the player back to its original position in the tab.

## Supported Sites
- Netflix, Disney+, YouTube, Prime Video, Apple TV+
- TVING, Wavve, Coupang Play, Watcha, CHZZK, Twitch
- Any standard HTML5 `<video>` player (including Shadow DOM players)

## Installation
1. Open `chrome://extensions` in Chrome
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select the `Media-PIP` folder

## Notes
- Requires Chrome 116+ (Document Picture-in-Picture API).
- Closing the original tab will also close the PiP window.
- When launching from the context menu or popup, if browser security requires direct page interaction, a one-click **`Click to Open PiP`** banner will appear at the top of the page.
