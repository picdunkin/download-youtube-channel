#!/usr/bin/env node

const fs = require('node:fs/promises');
const path = require('node:path');
const { YouTubeTranscriptApi } = require('@playzone/youtube-transcript/dist/api');

const DEFAULT_CONCURRENCY = 6;
const DEFAULT_TRANSCRIPT_CONCURRENCY = 1;
const TRANSCRIPT_RETRY_LIMIT = 4;
const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
];

async function main() {
  const options = parseArgs(process.argv.slice(2));
  logStep('start', 'Parsed CLI arguments.');

  if (!options.channelUrl) {
    printUsage();
    process.exitCode = 1;
    return;
  }

  const { Innertube } = await import('youtubei.js');
  logStep('youtube', 'Initialized youtubei.js client.');
  const youtube = await Innertube.create({ retrieve_player: false });
  const transcriptApi = new YouTubeTranscriptApi();
  const fetchTranscriptWithLimit = createLimiter(options.transcriptConcurrency);

  logStep('channel', `Resolving channel URL: ${options.channelUrl}`);
  const channelId = await resolveChannelId(youtube, options.channelUrl);
  logStep('channel', `Resolved channel ID: ${channelId}`);
  const channel = await youtube.getChannel(channelId);
  const channelName = sanitizePathSegment(channel.metadata.title || channelId);
  const outputDir = path.resolve(options.outputDir, channelName);

  await fs.mkdir(outputDir, { recursive: true });
  logStep('fs', `Ensured output directory exists: ${outputDir}`);

  logStep('channel', `Collecting ${options.format} videos for channel ${channel.metadata.title || channelId}`);
  const videoRefs = await collectVideoRefs(youtube, channel, options.format);
  const seenVideoIds = new Set();
  const uniqueVideoRefs = videoRefs.filter((video) => {
    if (!video.id || seenVideoIds.has(video.id)) {
      return false;
    }

    seenVideoIds.add(video.id);
    return true;
  });

  console.log(`Channel: ${channel.metadata.title || channelId}`);
  console.log(`Found ${uniqueVideoRefs.length} ${options.format} video reference(s).`);
  console.log(`Writing to ${outputDir}`);
  logStep('download', `Starting video processing with concurrency=${options.concurrency}, transcriptConcurrency=${options.transcriptConcurrency}`);

  const results = await mapLimit(uniqueVideoRefs, options.concurrency, async (videoRef, index) => {
    try {
      logStep('video', `[${index + 1}/${uniqueVideoRefs.length}] Fetching metadata for ${videoRef.id} (${videoRef.title})`);
      const video = await fetchVideoMetadata(youtube, videoRef);
      logStep('video', `[${index + 1}/${uniqueVideoRefs.length}] Metadata ready for ${video.title}`);

      if (!isWithinDateRange(video.createdAt, options.dateFrom, options.dateTo)) {
        logStep('skip', `[${index + 1}/${uniqueVideoRefs.length}] Skipped ${video.title}: outside date range`);
        return { status: 'skipped', title: video.title, reason: 'outside date range' };
      }

      logStep('transcript', `[${index + 1}/${uniqueVideoRefs.length}] Queueing transcript fetch for ${video.title}`);
      video.transcript = await fetchTranscriptWithLimit(() => fetchTranscript(transcriptApi, video.id));
      logStep(
        'transcript',
        `[${index + 1}/${uniqueVideoRefs.length}] Transcript ${video.transcript ? 'fetched' : 'empty'} for ${video.title}`
      );

      const fileName = await nextAvailableFileName(outputDir, sanitizePathSegment(video.title), '.md');
      const filePath = path.join(outputDir, fileName);

      await fs.writeFile(filePath, renderMarkdown(video), 'utf8');
      logStep('write', `[${index + 1}/${uniqueVideoRefs.length}] Wrote ${filePath}`);
      return { status: 'written', title: video.title, filePath };
    } catch (error) {
      logStep('error', `[${index + 1}/${uniqueVideoRefs.length}] Failed ${videoRef.title || videoRef.id}: ${error.message}`);
      return {
        status: 'failed',
        title: videoRef.title || videoRef.id,
        reason: error.message
      };
    }
  });

  const written = results.filter((result) => result.status === 'written');
  const skipped = results.filter((result) => result.status === 'skipped');
  const failed = results.filter((result) => result.status === 'failed');

  console.log('');
  console.log(`Done. Wrote ${written.length} file(s), skipped ${skipped.length}, failed ${failed.length}.`);

  for (const failure of failed) {
    console.error(`Failed: ${failure.title} - ${failure.reason}`);
  }
}

function parseArgs(args) {
  const options = {
    channelUrl: '',
    format: 'both',
    dateFrom: null,
    dateTo: null,
    outputDir: '.',
    concurrency: DEFAULT_CONCURRENCY,
    transcriptConcurrency: DEFAULT_TRANSCRIPT_CONCURRENCY
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (!arg.startsWith('--') && !options.channelUrl) {
      options.channelUrl = arg;
      continue;
    }

    const [name, inlineValue] = arg.split('=', 2);
    const value = inlineValue ?? args[index + 1];

    if (inlineValue === undefined && name !== '--help') {
      index += 1;
    }

    switch (name) {
      case '--format':
        if (!['long', 'short', 'both'].includes(value)) {
          throw new Error('--format must be one of: long, short, both');
        }
        options.format = value;
        break;
      case '--date-from':
        options.dateFrom = parseCliDate(value, '--date-from');
        break;
      case '--date-to':
        options.dateTo = parseCliDate(value, '--date-to');
        break;
      case '--output-dir':
        options.outputDir = value;
        break;
      case '--concurrency':
        options.concurrency = Number.parseInt(value, 10);
        if (!Number.isInteger(options.concurrency) || options.concurrency < 1) {
          throw new Error('--concurrency must be a positive integer');
        }
        break;
      case '--transcript-concurrency':
        options.transcriptConcurrency = Number.parseInt(value, 10);
        if (!Number.isInteger(options.transcriptConcurrency) || options.transcriptConcurrency < 1) {
          throw new Error('--transcript-concurrency must be a positive integer');
        }
        break;
      case '--help':
        printUsage();
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (options.dateFrom && options.dateTo && options.dateFrom > options.dateTo) {
    throw new Error('--date-from must be before or equal to --date-to');
  }

  return options;
}

function printUsage() {
  console.log(`
Usage:
  node download-channel.js <youtube-channel-link> [options]

Options:
  --format long|short|both   Download regular videos, shorts, or both. Default: both
  --date-from d.m.Y          Optional inclusive publish date lower bound
  --date-to d.m.Y            Optional inclusive publish date upper bound
  --output-dir <path>        Parent output folder. Default: current directory
  --concurrency <number>     Parallel video jobs. Default: ${DEFAULT_CONCURRENCY}
  --transcript-concurrency   Parallel transcript jobs. Default: ${DEFAULT_TRANSCRIPT_CONCURRENCY}

Example:
  node download-channel.js https://www.youtube.com/@kallawaymarketing --format long --date-from 1.4.2025 --date-to 30.4.2025
`.trim());
}

async function resolveChannelId(youtube, channelUrl) {
  const endpoint = await youtube.resolveURL(channelUrl);
  const channelId = endpoint?.payload?.browseId;

  if (!channelId) {
    throw new Error(`Could not resolve channel URL: ${channelUrl}`);
  }

  return channelId;
}

async function collectVideoRefs(youtube, channel, format) {
  const groups = [];

  if (format === 'long' || format === 'both') {
    logStep('channel', 'Loading long-form videos tab.');
    groups.push(await channel.getVideos());
  }

  if (format === 'short' || format === 'both') {
    logStep('channel', 'Loading shorts tab.');
    groups.push(await channel.getShorts());
  }

  const allVideos = [];

  await Promise.all(groups.map(async (feed, groupIndex) => {
    let currentFeed = feed;
    let pageIndex = 1;

    while (currentFeed) {
      const pageVideos = currentFeed.videos.map(toVideoRef).filter(Boolean);
      allVideos.push(...pageVideos);
      logStep('channel', `Collected ${pageVideos.length} videos from feed ${groupIndex + 1}, page ${pageIndex}`);

      if (!currentFeed.has_continuation) {
        break;
      }

      logStep('channel', `Fetching continuation for feed ${groupIndex + 1}, page ${pageIndex + 1}`);
      currentFeed = await currentFeed.getContinuation();
      pageIndex += 1;
    }
  }));

  return allVideos;
}

function toVideoRef(video) {
  const id = video.video_id || video.id;

  if (!id) {
    return null;
  }

  return {
    id,
    title: video.title?.toString?.() || String(video.title || id)
  };
}

async function fetchVideoMetadata(youtube, videoRef) {
  const info = await youtube.getBasicInfo(videoRef.id);
  const microformat = info.page[0]?.microformat;
  const createdAt = parseYouTubeDate(microformat?.publish_date || microformat?.upload_date);
  const title = info.basic_info.title || microformat?.title?.toString?.() || videoRef.title || videoRef.id;
  const description = info.basic_info.short_description || microformat?.description?.toString?.() || '';
  const durationSeconds = microformat?.length_seconds || info.basic_info.duration || 0;

  return {
    id: videoRef.id,
    title,
    link: `https://youtu.be/${videoRef.id}`,
    createdAt,
    duration: formatDuration(durationSeconds),
    description,
    transcript: ''
  };
}

async function fetchTranscript(transcriptApi, videoId) {
  for (let attempt = 0; attempt <= TRANSCRIPT_RETRY_LIMIT; attempt += 1) {
    try {
      logStep('transcript', `Fetching transcript for ${videoId}, attempt ${attempt + 1}`);
      const transcript = await transcriptApi.fetch(videoId, ['en']);
      return transcript
        .toRawData()
        .map((snippet) => snippet.text)
        .join('\n');
    } catch (error) {
      logStep('transcript', `Transcript request failed for ${videoId} on attempt ${attempt + 1}: ${error.message}`);
      if (!shouldRetryTranscriptRequest(error) || attempt === TRANSCRIPT_RETRY_LIMIT) {
        return '';
      }

      logStep('transcript', `Retrying ${videoId} after ${getTranscriptRetryDelayMs(attempt)}ms`);
      await sleep(getTranscriptRetryDelayMs(attempt));
    }
  }

  return '';
}

function renderMarkdown(video) {
  return [
    `**Created**:: [[${formatCreatedDate(video.createdAt)}]]`,
    `**Link**:: ${video.link}`,
    `**Duration**:: ${video.duration}`,
    '',
    `![${escapeMarkdownAlt(video.title)}](${video.link})`,
    '',
    '# Content',
    '',
    '# YouTube Details',
    '',
    '## YouTube Description',
    '',
    video.description.trim(),
    '',
    '## YouTube Transcript',
    '',
    video.transcript.trim(),
    ''
  ].join('\n');
}

function parseCliDate(value, flagName) {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value || '');

  if (!match) {
    throw new Error(`${flagName} must use d.m.Y format, for example 16.4.2025`);
  }

  const day = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const year = Number.parseInt(match[3], 10);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error(`${flagName} is not a valid date`);
  }

  return date;
}

function parseYouTubeDate(value) {
  if (!value) {
    return null;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isWithinDateRange(date, dateFrom, dateTo) {
  if (!date) {
    return true;
  }

  const dateOnly = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

  if (dateFrom && dateOnly < dateFrom) {
    return false;
  }

  if (dateTo && dateOnly > dateTo) {
    return false;
  }

  return true;
}

function formatCreatedDate(date) {
  if (!date) {
    return 'Unknown';
  }

  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');

  return `${year}-${month}-${day} ${WEEKDAYS[date.getUTCDay()]}`;
}

function formatDuration(totalSeconds) {
  const seconds = Number.parseInt(totalSeconds, 10);

  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 'Unknown';
  }

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`;
  }

  return `${minutes}:${String(remainingSeconds).padStart(2, '0')}`;
}

function sanitizePathSegment(value) {
  const sanitized = value
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);

  return sanitized || 'untitled';
}

function escapeMarkdownAlt(value) {
  return value.replace(/[[\]]/g, '\\$&');
}

function shouldRetryTranscriptRequest(error) {
  const status = error?.response?.status;
  return status === 429 || status >= 500;
}

function getTranscriptRetryDelayMs(attempt) {
  return 1000 * (2 ** attempt);
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function logStep(step, message) {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] [${step}] ${message}`);
}

async function nextAvailableFileName(outputDir, baseName, extension) {
  let candidate = `${baseName}${extension}`;
  let counter = 2;

  while (true) {
    try {
      await fs.access(path.join(outputDir, candidate));
      candidate = `${baseName} (${counter})${extension}`;
      counter += 1;
    } catch (error) {
      if (error.code === 'ENOENT') {
        return candidate;
      }

      throw error;
    }
  }
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex], currentIndex);
    }
  });

  await Promise.all(workers);
  return results;
}

function createLimiter(limit) {
  const queue = [];
  let activeCount = 0;

  const runNext = () => {
    if (activeCount >= limit || queue.length === 0) {
      return;
    }

    activeCount += 1;
    const { task, resolve, reject } = queue.shift();

    Promise.resolve()
      .then(task)
      .then(resolve, reject)
      .finally(() => {
        activeCount -= 1;
        runNext();
      });
  };

  return (task) => new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    runNext();
  });
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
