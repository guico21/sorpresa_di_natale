# Christmas Moment

A mobile-first Christmas camera experience with an Instagram-style, swipeable story after face detection.

## Run locally

```bash
python -m http.server 8000
```

Open `http://localhost:8000`. Camera access requires HTTPS or localhost. The slideshow JSON files are fetched by the browser, so do not open `index.html` directly as a `file://` URL.

## How the experience works

The camera detects a single face and produces a `segmentKey`. The result name appears as the Christmas reveal. When the visitor chooses **Discover your story**, the camera stream is stopped and the matching slideshow is loaded.

The slideshow is designed for phones: swipe left to advance and right to go back. Trackpad horizontal scrolling and keyboard arrow keys are also supported. The centred dots show the total slide count and current position; they are indicators, not navigation buttons. There are no Back, Continue or Check Answer controls inside the slideshow. Swipe past the final story slide to reach the envelope finale.

On a question slide, tapping an answer validates it immediately. A correct answer turns Christmas green and unlocks the next slide. A wrong answer wobbles, turns muted red and becomes disabled, while the visitor can still choose from the remaining answers. The slide stays locked until the correct answer is tapped.

After the visitor swipes past the final story slide, a gently floating envelope appears in the centre. Tapping it opens the envelope and reveals that sector's PNG present. This is the end of the game; the slideshow does not return to the welcome page.

## Add a different story for each camera result

All story configuration lives in `slideshows/`. The `manifest.json` file maps each camera result to a JSON file:

```json
{
  "default": "template.json",
  "scenarios": {
    "woman_under_40": "scenarios/woman_under_40.json",
    "woman_over_40": "scenarios/woman_over_40.json",
    "man_over_40": "scenarios/man_over_40.json",
    "man_under_40": "scenarios/man_under_40.json",
    "woman_exactly_40": "scenarios/woman_exactly_40.json",
    "man_exactly_40": "scenarios/man_exactly_40.json"
  }
}
```

Each scenario file already exists under `slideshows/scenarios/`. Edit the relevant file to customise that audience. `template.json` is the fallback and a clean reference to copy when adding another scenario. The scenario key is built from the detected gender and age bracket, not from the display name.

## Slide configuration format

A configuration contains a `storyTitle` and an ordered `slides` array. The number of progress dots is generated from the number of entries in this array.

A normal story slide:

```json
{
  "id": "opening",
  "type": "story",
  "eyebrow": "A LITTLE CHRISTMAS STORY",
  "title": "Your story begins here.",
  "text": "Write the message for this slide. New lines are supported.",
  "image": "assets/my-christmas-image.webp",
  "imageAlt": "A short description of the image"
}
```

The `image` and `imageAlt` fields are optional. Image paths are resolved relative to `index.html`, so `assets/example.webp` is a suitable path for an image stored in the project's assets folder.

A question slide:

```json
{
  "id": "christmas-question",
  "type": "question",
  "eyebrow": "A LITTLE CHRISTMAS QUIZ",
  "title": "A question for you.",
  "text": "Optional supporting text above the question.",
  "prompt": "Which answer is correct?",
  "options": [
    { "value": "answer-a", "label": "First answer" },
    { "value": "answer-b", "label": "Second answer" },
    { "value": "answer-c", "label": "Third answer" },
    { "value": "answer-d", "label": "Fourth answer" }
  ],
  "correctAnswer": "answer-b",
  "correctFeedback": "That's right. The next page is unlocked.",
  "incorrectFeedback": "Not quite. Have another go."
}
```

A question needs between 2 and 4 options. Every option must have a unique `value` and a visible `label`. `correctAnswer` must exactly match one option's `value`. `correctFeedback` and `incorrectFeedback` are optional. Wrong options are disabled immediately after selection, while the other choices remain available. The slide stays locked until the correct option is selected.

Every slide needs a unique `id`, `type`, and `title`. Use `type: "story"` for a normal slide and `type: "question"` for a gated question. `text` and `eyebrow` are optional. JSON does not support comments, so keep notes in this README rather than inside the configuration files.

## Camera result event

When detection completes, the app sets `window.demographicResult` and dispatches `demographic-detected`:

```js
window.addEventListener('demographic-detected', (event) => {
  const profile = event.detail;
  // gender: "man" | "woman"
  // ageBracket: "under_40" | "over_40" | "exactly_40"
  // segmentKey: e.g. "woman_under_40"
  // displayName: assigned name or fallback message
  // matched: whether a name was assigned
});
```

Human.js 3.3.6 runs in the browser. Age and gender are estimates, not verified demographic information. Camera frames are processed locally and are not recorded or uploaded by this app. The camera stream is stopped when the visitor opens the slideshow, or when they return to the welcome screen.


## Configure the final gift for each sector

Every scenario JSON file has its own `gift` object. The `image` field must point to a PNG file in the project. Each of the six scenario files already points to a separate image in `assets/gifts/`, so you can replace that file with the real present for that audience and keep the filename unchanged. You can also change the path in the JSON file.

```json
{
  "gift": {
    "image": "assets/gifts/woman_under_40.png",
    "imageAlt": "A description of the present",
    "title": "A little gift for you.",
    "message": "Your personal Christmas message goes here."
  }
}
```

`gift.image` is required and must end in `.png`. `imageAlt`, `title` and `message` are optional. The envelope artwork and opening animation are shared by all sectors; only the PNG and the copy are configured per scenario. The PNG files currently included in `assets/gifts/` are visual placeholders. Replace each one with the correct present image, ideally a transparent-background PNG for the cleanest result.
