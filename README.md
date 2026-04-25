# transript-test

A small Node.js CLI for downloading YouTube channel videos or Shorts and exporting each item as a Markdown file with:

- publish date
- video link
- duration
- description
- transcript text

## Requirements

- Node.js 18 or newer
- npm

## Install

```bash
npm install
```

## Usage

Run the downloader with a YouTube channel URL:

```bash
node download-channel.js <youtube-channel-link> [options]
```

Example:

```bash
node download-channel.js https://www.youtube.com/@kallawaymarketing --format long --date-from 1.4.2025 --date-to 30.4.2025
```

## Options

- `--format long|short|both`  
  Download regular videos, Shorts, or both. Default: `both`

- `--date-from d.m.Y`  
  Inclusive publish date lower bound

- `--date-to d.m.Y`  
  Inclusive publish date upper bound

- `--output-dir <path>`  
  Parent output directory. Default: current directory

- `--concurrency <number>`  
  Number of video jobs to process in parallel. Default: `6`

- `--transcript-concurrency <number>`  
  Number of transcript jobs to process in parallel. Default: `1`

- `--help`  
  Print usage information

## Output

Files are written to:

```text
<output-dir>/<channel-name>/*.md
```

Each Markdown file includes:

- a created date field
- the YouTube link
- the video duration
- the video description
- the fetched transcript

If a file name already exists, the script automatically adds a numeric suffix like ` (2)`.

## How it works

- Resolves the channel URL to a YouTube channel ID
- Loads the channel's videos and/or Shorts
- Fetches metadata for each video
- Fetches the English transcript when available
- Writes one Markdown file per video

## Scripts

- `npm run download:channel` - run `download-channel.js`
- `npm test` - runs `test-youtube-transcript.js`
- `npm run transcript:test` - same as `npm test`

Note: the current `package.json` references `test-youtube-transcript.js`, but that file is not present in this repository snapshot.

## Example Markdown

```md
**Created**:: [[2025-04-16 Wednesday]]
**Link**:: https://youtu.be/example
**Duration**:: 12:34

![Video title](https://youtu.be/example)

# Content

# YouTube Details

## YouTube Description

Video description goes here.

## YouTube Transcript

Transcript text goes here.
```

## Troubleshooting

- If the channel URL cannot be resolved, make sure you are passing a valid YouTube channel link.
- If transcripts are missing, the video may not have an English transcript available.
- If you hit rate limits, reduce `--concurrency` or `--transcript-concurrency`.
