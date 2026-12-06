# Keep It — Yearbook prototype

A front-end prototype for collecting moments, media, thoughts, and ratings, then shaping them into a personal yearbook.

## Files

- `outputs/Remember This Year.html` — current interactive prototype
- `outputs/Logo directions.html` — logo explorations

Open the HTML file in a browser to explore the interface. AI-powered yearbook generation and hosted asset storage require the original connected app environment; they are not available in a regular local browser preview.

## Moving your saved archive to another laptop

Your memories are stored in the browser on the device where you added them. They are separate from these project files and are not included in Git automatically.

1. In the app, open **You → Export archive**. The exported JSON contains your entries, preferences, handwriting data, and media stored locally by the prototype.
2. Keep that archive somewhere private. It may contain personal notes and photos. This repository ignores `keep-it-archive-*.json` by default so it is not accidentally published.
3. On the new laptop, open the app, choose **You → Import archive**, and select the JSON file.

Some attachments stored by the connected app may remain hosted there rather than locally. The export identifies these separately; they may require the original connected environment to retrieve.

## Development notes

This is currently a standalone HTML prototype, not an iOS app or a production website. The project can later be rebuilt as an Expo/React Native or SwiftUI app, with a proper account and private media storage layer.
