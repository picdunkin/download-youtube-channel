const { YouTubeTranscriptApi } = require('@playzone/youtube-transcript/dist/api');

const VIDEO_ID = 'OsNl9ijy3pE';

async function main() {
  const api = new YouTubeTranscriptApi();

  console.log(`Fetching transcript for https://www.youtube.com/watch?v=${VIDEO_ID}`);

  const transcript = await api.fetch(VIDEO_ID, ['en']);
  const snippets = transcript.toRawData();

  console.log('');
  console.log('Transcript metadata');
  console.log(`- language: ${transcript.language} (${transcript.languageCode})`);
  console.log(`- generated: ${transcript.isGenerated}`);
  console.log(`- snippets: ${transcript.length}`);

  console.log('');
  console.log('First 10 snippets');
  snippets.slice(0, 10).forEach((snippet, index) => {
    const start = snippet.start.toFixed(2).padStart(8, ' ');
    console.log(`${String(index + 1).padStart(2, ' ')}. [${start}s] ${snippet.text}`);
  });
}

main().catch((error) => {
  console.error('');
  console.error('Transcript fetch failed.');
  console.error(`- name: ${error.name}`);
  console.error(`- message: ${error.message}`);

  if (error.cause) {
    console.error(`- cause: ${error.cause}`);
  }

  process.exitCode = 1;
});
