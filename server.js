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

const jobs = {};

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.post('/transcribe', async (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'No URL provided' });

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

  const jobId = crypto.randomUUID();
  jobs[jobId] = { status: 'processing', url };
  processContent(jobId, url);
  return res.json({ status: 'processing', jobId });
});

app.get('/status/:jobId', (req, res) => {
  const job = jobs[req.params.jobId];
  if (!job) return res.status(404).json({ error: 'Job not found' });
  return res.json(job);
});

async function processContent(jobId, url) {
  try {
    let content = null;

    if (url.includes('tiktok.com')) {
      content = await extractTikTok(url);
    } else if (url.includes('instagram.com')) {
      content = await extractInstagram(url);
    }

    if (!content) {
      content = await transcribeAudio(url);
    }

    if (!content) {
      jobs[jobId] = { status: 'error', error: 'Could not extract content' };
      return;
    }

    await supabase.from('recipes').update({ content }).eq('url', url);
    jobs[jobId] = { status: 'done', content };

  } catch(err) {
    console.error('Job failed:', err.message);
    jobs[jobId] = { status: 'error', error: err.message };
  }
}

async function extractTikTok(url) {
  try {
    // Get video ID from URL
    const videoIdMatch = url.match(/video\/(\d+)/);
    if (!videoIdMatch) return null;
    const videoId = videoIdMatch[1];

    // Try TikTok oEmbed API to get caption/description
    const oembedRes = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`);
    if (oembedRes.ok) {
      const data = await oembedRes.json();
      if (data.title && data.title.length > 20) {
        return `TikTok by ${data.author_name}:\n${data.title}`;
      }
    }

    // Try scraping the page directly
    const pageRes = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15',
        'Accept-Language': 'en-US,en;q=0.9',
      }
    });
    if (pageRes.ok) {
      const html = await pageRes.text();
      const descMatch = html.match(/"desc":"([^"]+)"/);
      if (descMatch && descMatch[1].length > 20) {
        return `TikTok recipe:\n${descMatch[1].replace(/\\n/g, '\n')}`;
      }
    }
  } catch(e) {
    console.error('TikTok extract error:', e.message);
  }
  return null;
}

async function extractInstagram(url) {
  try {
    // Try scraping Instagram page for caption
    const pageRes = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15',
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept': 'text/html,application/xhtml+xml',
      }
    });
    if (pageRes.ok) {
      const html = await pageRes.text();
      // Try meta description
      const metaMatch = html.match(/<meta property="og:description" content="([^"]+)"/);
      if (metaMatch && metaMatch[1].length > 30) {
        const caption = metaMatch[1].replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n));
        return `Instagram recipe:\n${caption}`;
      }
    }
  } catch(e) {
    console.error('Instagram extract error:', e.message);
  }
  return null;
}

async function transcribeAudio(url) {
  const tmpDir = os.tmpdir();
  const audioPath = path.join(tmpDir, `shefa_${Date.now()}.mp3`);
  try {
    execSync(
      `yt-dlp -x --audio-format mp3 --audio-quality 5 -o "${audioPath}" "${url}" --no-playlist --max-filesize 25m`,
      { timeout: 90000 }
    );
    if (!fs.existsSync(audioPath)) return null;

    const transcription = await openai.audio.transcriptions.create({
      file: fs.createReadStream(audioPath),
      model: 'whisper-1',
      language: 'en',
    });
    fs.unlinkSync(audioPath);
    return transcription.text ? 'Transcript:\n' + transcription.text : null;
  } catch(err) {
    if (fs.existsSync(audioPath)) try { fs.unlinkSync(audioPath); } catch(e) {}
    return null;
  }
}

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`Shefa transcription running on port ${PORT}`));
