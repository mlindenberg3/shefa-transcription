const express = require('express');
const { OpenAI } = require('openai');
const { createClient } = require('@supabase/supabase-js');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const app = express();
app.use(express.json());

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// In-memory job store
const jobs = {};

app.get('/health', (req, res) => res.json({ status: 'ok' }));

// Start transcription job — returns immediately with job ID
app.post('/transcribe', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'No URL provided' });

  // Check cache first
  try {
    const { data: existing } = await supabase
      .from('recipes')
      .select('content, title')
      .eq('url', url)
      .not('content', 'is', null)
      .single();

    if (existing?.content && existing.content.length > 100) {
      return res.json({ status: 'done', content: existing.content, cached: true });
    }
  } catch(e) {}

  // Create job ID and start processing in background
  const jobId = crypto.randomUUID();
  jobs[jobId] = { status: 'processing', url };

  // Run transcription in background without blocking
  processTranscription(jobId, url);

  return res.json({ status: 'processing', jobId });
});

// Check job status
app.get('/status/:jobId', (req, res) => {
  const job = jobs[req.params.jobId];
  if (!job) return res.status(404).json({ error: 'Job not found' });
  return res.json(job);
});

async function processTranscription(jobId, url) {
  const tmpDir = os.tmpdir();
  const audioPath = path.join(tmpDir, `shefa_${Date.now()}.mp3`);

  try {
    console.log('Downloading audio:', url);
    execSync(
      `yt-dlp -x --audio-format mp3 --audio-quality 5 -o "${audioPath}" "${url}" --no-playlist --max-filesize 25m`,
      { timeout: 90000 }
    );

    if (!fs.existsSync(audioPath)) {
      jobs[jobId] = { status: 'error', error: 'Could not download audio' };
      return;
    }

    console.log('Transcribing...');
    const transcription = await openai.audio.transcriptions.create({
      file: fs.createReadStream(audioPath),
      model: 'whisper-1',
      language: 'en',
    });

    fs.unlinkSync(audioPath);

    const content = 'Transcript:\n' + transcription.text;

    // Save to Supabase cache
    await supabase.from('recipes').update({ content }).eq('url', url);

    jobs[jobId] = { status: 'done', content };
    console.log('Job done:', jobId);

  } catch(err) {
    console.error('Job failed:', err.message);
    if (fs.existsSync(audioPath)) fs.unlinkSync(audioPath);
    jobs[jobId] = { status: 'error', error: err.message };
  }
}

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`Shefa transcription running on port ${PORT}`));
