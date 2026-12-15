# Aria

**Paint music in the air.** Aria is an instrument you play by painting with your hands in front of a webcam. Point a finger and draw. Every stroke becomes a melody:

- **Height** sets the pitch. It uses a pentatonic scale, so every note sounds good together.
- **Speed** sets the volume and brush width.
- **Left to right** sets the stereo position.
- **Colour** picks the instrument: blue is glass bells, gold is a flute, rose is strings and sage is a marimba.

Hand tracking runs entirely in the browser with [MediaPipe Hand Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker). No video is uploaded anywhere.

Built for **InnovArt 2027: Art and Technology Hack Day**. It covers these topics: developing equipment, instruments and tools for art; transforming artistic expression across media and senses; advancing interactivity and immersion; and promoting adaptive art.

## Gestures

| Gesture | What it does |
|---|---|
| Point one finger | Paint and play notes |
| Open palm | Lift the brush (with sound cues on, a quiet tone tells you which note your hand is on) |
| Closed fist | Hold a chord |
| Pinch thumb and index finger | Switch to the next colour or instrument |
| Swipe an open palm to the left | Undo the last stroke |
| Second hand | Paint a second voice for harmony (not in One-hand mode) |

**Keyboard:** 1–4 switch colour · Z undo · C clear · H chord · R record · S save to gallery

**Mouse and touch:** press and drag on the canvas. This works without a camera too.

## Accessibility

- **Seated mode** moves the note range lower and makes it smaller, so you can reach every note from a chair.
- **Large gesture zones** use one octave of six wide notes instead of two octaves.
- **Sound cues** play a soft blip when a hand enters or leaves the frame, and a quiet guide tone that tracks your hand height while the brush is lifted.
- **One-hand mode** puts every control on a single hand.

## Run it locally

The camera only works over `https://` or on `localhost`, so open the page through a local server rather than by double-clicking the file:

```bash
cd aria
python3 -m http.server 8000
# then open http://localhost:8000
```

## Put it online (GitHub Pages)

1. Create a new public repository on GitHub and upload `index.html`, `style.css`, `app.js` and this README.
2. In the repository, go to **Settings → Pages**, set **Source** to "Deploy from a branch", choose `main` and `/ (root)`, and save.
3. After a minute, your app is live at `https://<your-username>.github.io/<repo-name>/`. Use this link on Devpost and in the presentation form.

## How it works

1. `getUserMedia` opens the webcam. Each video frame goes to MediaPipe's Hand Landmarker, which returns 21 points per hand.
2. **Gesture detection** compares each fingertip's distance from the wrist with its middle joint's distance, to tell whether each finger is extended. The combination of extended fingers gives point, palm, fist or pinch. A gesture must hold for 3 frames to count, which stops flicker.
3. **Painting:** the index fingertip is smoothed, then drawn as strokes whose width follows the hand's speed.
4. **Music:** the fingertip's height maps to a note in the scale. A new note plays when the note changes or as you keep moving. Instruments are made with the Web Audio API (oscillators, filters, envelopes and reverb), so no sound files are needed.
5. **Record** captures the canvas and the audio together into a video file. **Save to gallery** keeps the painting and its melody in your browser, so you can replay the melody later.

## Files

- `index.html` – the page layout
- `style.css` – the gallery-style design
- `app.js` – hand tracking, gestures, painting, sound, recording and gallery
