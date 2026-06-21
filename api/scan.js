// api/scan.js
// Vercel serverless function — runs server-side, keeps API keys secret.
// Env vars needed (set in Vercel dashboard): YOUTUBE_API_KEY, GROQ_API_KEY

const CHANNEL_CONTEXT = {
  cipherjd: "CipherJD Tech Growth — Hindi/Hinglish tech & free AI tools channel. Tone: FOMO-driven, sharp, fast. Formula: 'Ye Tool India Mein Kisi Ko Nahi Pata' style hooks.",
  mysticfear: "Mystic Fear — Hindi horror storytelling channel. Tone: eerie, dark, suspenseful, atmospheric.",
  mindcontrol: "MindControl AI — dark truths and AI topics channel. Tone: mysterious, thought-provoking, slightly conspiratorial but factual."
};
const ALLOWED_DAYS = [7, 30, 90];
const ALLOWED_CHANNELS = Object.keys(CHANNEL_CONTEXT);

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const YT_KEY = process.env.YOUTUBE_API_KEY;
  const GROQ_KEY = process.env.GROQ_API_KEY;
  if (!YT_KEY || !GROQ_KEY) {
    return res.status(500).json({ error: 'Server keys not configured. Add YOUTUBE_API_KEY and GROQ_API_KEY in Vercel project settings.' });
  }

  let { keyword, days, channel } = req.body || {};
  keyword = (keyword || '').toString().trim().slice(0, 100);
  days = ALLOWED_DAYS.includes(Number(days)) ? Number(days) : 30;
  channel = ALLOWED_CHANNELS.includes(channel) ? channel : 'cipherjd';
  if (!keyword) return res.status(400).json({ error: 'Keyword required' });

  try {
    const videos = await fetchYouTubeData(keyword, days, YT_KEY);
    if (videos.length === 0) {
      return res.status(200).json({ videos: [], analysis: null });
    }
    const analysis = await analyzeWithGroq(keyword, channel, videos, GROQ_KEY);
    return res.status(200).json({ videos, analysis });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Something went wrong' });
  }
}

async function fetchYouTubeData(keyword, days, YT_KEY) {
  const publishedAfter = new Date(Date.now() - days * 86400000).toISOString();
  const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(keyword)}&type=video&order=viewCount&maxResults=15&publishedAfter=${publishedAfter}&key=${YT_KEY}`;
  const searchRes = await fetch(searchUrl);
  const searchData = await searchRes.json();
  if (searchData.error) throw new Error('YouTube API: ' + searchData.error.message);

  const items = searchData.items || [];
  if (items.length === 0) return [];

  const videoIds = items.map(it => it.id.videoId).join(',');
  const statsRes = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${videoIds}&key=${YT_KEY}`);
  const statsData = await statsRes.json();
  if (statsData.error) throw new Error('YouTube API: ' + statsData.error.message);
  const statsMap = {};
  (statsData.items || []).forEach(v => statsMap[v.id] = v.statistics);

  const channelIds = [...new Set(items.map(it => it.snippet.channelId))].join(',');
  const chanRes = await fetch(`https://www.googleapis.com/youtube/v3/channels?part=statistics&id=${channelIds}&key=${YT_KEY}`);
  const chanData = await chanRes.json();
  if (chanData.error) throw new Error('YouTube API: ' + chanData.error.message);
  const chanMap = {};
  (chanData.items || []).forEach(c => chanMap[c.id] = c.statistics);

  const videos = items.map(it => {
    const vid = it.id.videoId;
    const stats = statsMap[vid] || {};
    const chanStats = chanMap[it.snippet.channelId] || {};
    const views = parseInt(stats.viewCount || 0);
    const subs = chanStats.hiddenSubscriberCount ? null : parseInt(chanStats.subscriberCount || 0);
    const outlierRatio = (subs && subs > 0) ? views / subs : null;
    return {
      title: it.snippet.title,
      channelTitle: it.snippet.channelTitle,
      thumb: it.snippet.thumbnails?.medium?.url || it.snippet.thumbnails?.default?.url,
      publishedAt: it.snippet.publishedAt,
      views,
      subs,
      outlierRatio,
    };
  });

  videos.sort((a, b) => (b.outlierRatio || 0) - (a.outlierRatio || 0));
  return videos;
}

async function analyzeWithGroq(keyword, channel, videos, GROQ_KEY) {
  const daysAgo = (dateStr) => Math.max(1, Math.floor((Date.now() - new Date(dateStr).getTime()) / 86400000));
  const topVideos = videos.slice(0, 10).map(v => ({
    title: v.title,
    views: v.views,
    subs: v.subs,
    outlier_ratio: v.outlierRatio ? Number(v.outlierRatio.toFixed(2)) : null,
    days_old: daysAgo(v.publishedAt)
  }));

  const systemPrompt = `Tum ek YouTube content strategist ho jo Hindi-speaking creators ke liye kaam karte ho. Channel context: ${CHANNEL_CONTEXT[channel]}

Tumhe ek keyword ke top-performing recent YouTube videos ka data milega. Isse analyze karke ek content opportunity assessment do.

STRICTLY JSON format mein reply karo, kuch aur text nahi:
{
  "score": <0-100 number, kitna strong opportunity hai is keyword pe content banane ka>,
  "scoreLabel": "<Hindi mein ek-do shabdon ka label, jaise 'Thanda', 'Garam Ho Raha', 'Aag Laga Do', 'Already Saturated'>",
  "reasoning": "<2-3 sentences Hinglish mein, kyun ye score diya, outliers ka mention karo agar relevant ho>",
  "hooks": [<5 Hinglish hook/title suggestions, channel ke tone ke according, 45-second short ke liye>],
  "relatedKeywords": [<5 related keyword angles jo explore kar sakte hain>]
}`;

  const userPrompt = `Keyword: "${keyword}"\n\nTop videos data:\n${JSON.stringify(topVideos, null, 2)}`;

  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + GROQ_KEY },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
      temperature: 0.7,
      response_format: { type: 'json_object' },
      max_tokens: 1024
    })
  });
  const data = await res.json();
  if (data.error) throw new Error('Groq API: ' + data.error.message);
  const raw = data.choices?.[0]?.message?.content || '{}';
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error('AI response parse failed');
  }
    }
                                             
