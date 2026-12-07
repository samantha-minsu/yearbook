# Keep It — Yearbook

A private-first yearbook app for collecting moments, media, thoughts, and ratings, then shaping them into a personal keepsake.

## Files

- `outputs/Remember This Year.html` — current interactive prototype
- `outputs/Logo directions.html` — logo explorations
- `App.tsx` — Expo app for iOS and Android; it hosts the original prototype in a local WebView to preserve its complete UI and interactions
- `NativePrototype.tsx` — an early native UI draft, kept for future screen-by-screen migration
- `app.json` — Expo app configuration

The Expo app currently opens the same HTML prototype inside the app, so its typed-star entry flow, editable poster and cover choices, attachment flows, browse filters and groupings, background options, handwriting font, yearbook screen, and archive tools are available without maintaining a second, divergent implementation. WebView runs in Expo Go on both platforms. Archive downloads are handed to the native share sheet so they can be saved to Files or shared to another device.

This is a compatibility bridge, not a completed screen-by-screen native rewrite. AI-assisted categorization, cloud sync, and generated yearbook layouts still require the connected app environment described below. `NativePrototype.tsx` is an early native draft and is not the screen currently shown when the app launches.

Open `outputs/Remember This Year.html` in a browser to explore the same interface outside the app. AI-powered yearbook generation, AI-assisted categorization, and hosted asset storage require the original connected app environment; they are not available in a regular local browser preview or the Expo WebView bridge.

## Moving your saved archive to another laptop

Your memories are stored in the browser on the device where you added them. They are separate from these project files and are not included in Git automatically.

1. In the app or HTML prototype, open **You → Export archive**. The exported JSON contains your entries, preferences, handwriting data, and media stored locally by the prototype. In the app, use the share sheet to save the export to Files.
2. Keep that archive somewhere private. It may contain personal notes and photos. This repository ignores `keep-it-archive-*.json` by default so it is not accidentally published.
3. On the new laptop, open the app, choose **You → Import archive**, and select the JSON file.

Some attachments stored by the connected app may remain hosted there rather than locally. The export identifies these separately; they may require the original connected environment to retrieve.

## Development notes

The Expo app uses the prototype’s browser storage inside its WebView. Each platform keeps that storage within the app sandbox; the archive export is the transfer path between devices. Cloud accounts and sync are not configured.
