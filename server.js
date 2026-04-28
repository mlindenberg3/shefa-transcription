const express = require('express');
const { OpenAI } = require('openai');
const { createClient } = require('@supabase/supabase-js');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const app = express();
app.use(express.json());

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.post('/transcribe', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'No URL provided' });

  try {
    // Check cache first
    const { data: existing } = await supabase
      .from('recipes')
      .select('content, title')
      .eq('url', url)
      .not('content', 'is', null)
      .single();

    if (existing?.content && existing.content.length > 100) {
      console.log('Cache hit:', url);
      return res.json({ content: existing.content, cached: true });
    }

    // Download audio
    const tmpDir = os.tmpdir();
    const audioPath = path.join(tmpDir, `shefa_${Date.now()}.mp3`);

    console.log('Downloading audio:', url);
    execSync(
      `yt-dlp -x --audio-format mp3 --audio-quality 5 -o "${audioPath}" "${url}" --no-playlist --max-filesize 25m`,
      { timeout: 60000 }
    );

    if (!fs.existsSync(audioPath)) {
      return res.status(422).json({ error: 'Could not download audio' });
    }

    const stats = fs.statSync(audioPath);
    console.log(`Audio downloaded: ${(stats.size / 1024 / 1024).toFixed(1)}MB`);

    // Transcribe with Whisper
    console.log('Transcribing...');
    const transcription = await openai.audio.transcriptions.create({
      file: fs.createReadStream(audioPath),
      model: 'whisper-1',
      language: 'en',
    });

    fs.unlinkSync(audioPath);

    const transcript = transcription.text;
    if (!transcript || transcript.length < 50) {
      return res.status(422).json({ error: 'Transcript too short' });
    }

    console.log('Done:', transcript.slice(0, 100));

    // Save to cache
    await supabase
      .from('recipes')
      .update({ content: 'Transcript:\n' + transcript })
      .eq('url', url);

    return res.json({ content: 'Transcript:\n' + transcript, cached: false });

  } catch (err) {
    console.error('Error:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`Shefa transcription running on port ${PORT}`));
