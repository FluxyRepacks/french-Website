const express = require('express');
const axios = require('axios');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3001;

const CACHE_FILE = path.join(__dirname, 'cache-traductions.json');
const GAMES_CACHE_FILE = path.join(__dirname, 'cache-jeux.json');
const PRICE_CACHE_FILE = path.join(__dirname, 'cache-prix.json');

const DEEPL_API_KEY = process.env.DEEPL_API_KEY;
let translator = null;
let deepl = null;

if (DEEPL_API_KEY) {
  try {
    deepl = require('deepl-node');
    translator = new deepl.Translator(DEEPL_API_KEY);
    console.log('✅ DeepL initialisé');
  } catch (e) {
    console.log('⚠️ DeepL non disponible:', e.message);
  }
}

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static('public'));

let cacheTraductions = {};
let cachePrix = {};

try {
  if (fs.existsSync(CACHE_FILE)) {
    cacheTraductions = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    console.log('✅ Cache traductions:', Object.keys(cacheTraductions).length);
  }
  if (fs.existsSync(PRICE_CACHE_FILE)) {
    cachePrix = JSON.parse(fs.readFileSync(PRICE_CACHE_FILE, 'utf8'));
    console.log('✅ Cache prix:', Object.keys(cachePrix).length);
  }
} catch (e) {
  console.log('⚠️ Erreur chargement cache:', e.message);
}

async function getPrixSteam(steamAppId) {
  if (!steamAppId) return null;
  
  try {
    const { data } = await axios.get(
      `https://store.steampowered.com/api/appdetails?appids=${steamAppId}&cc=be`,
      { timeout: 5000 }
    );
    
    if (data[steamAppId]?.success && data[steamAppId]?.data?.price_overview) {
      const price = data[steamAppId].data.price_overview;
      return {
        devise: price.currency,
        prixActuel: price.final / 100,
        prixInitial: price.initial / 100,
        remise: price.discount_percent,
        gratuit: false
      };
    } else if (data[steamAppId]?.data?.is_free) {
      return { gratuit: true, prixActuel: 0 };
    }
    
    return null;
  } catch (e) {
    console.log('⚠️ Erreur prix Steam:', e.message);
    return null;
  }
}

async function getHistoriquePrix(nomJeu, steamAppId) {
  const cacheKey = `${steamAppId}_${nomJeu}`;
  
  if (cachePrix[cacheKey]) {
    const age = Date.now() - cachePrix[cacheKey].timestamp;
    if (age < 6 * 60 * 60 * 1000) {
      return cachePrix[cacheKey].data;
    }
  }
  
  try {
    const searchUrl = `https://www.cheapshark.com/api/1.0/games?title=${encodeURIComponent(nomJeu)}&limit=5`;
    const { data: searchResults } = await axios.get(searchUrl, { timeout: 5000 });
    
    if (!searchResults || searchResults.length === 0) {
      return null;
    }
    
    let gameId = null;
    
    if (steamAppId) {
      const match = searchResults.find(g => g.steamAppID === String(steamAppId));
      if (match) gameId = match.gameID;
    }
    
    if (!gameId && searchResults[0]) {
      gameId = searchResults[0].gameID;
    }
    
    if (!gameId) return null;
    
    const detailsUrl = `https://www.cheapshark.com/api/1.0/games?id=${gameId}`;
    const { data: gameDetails } = await axios.get(detailsUrl, { timeout: 5000 });
    
    if (!gameDetails || !gameDetails.deals) {
      return null;
    }
    
    const steamDeals = gameDetails.deals.filter(d => d.storeID === "1");
    
    const historique = {
      gameId: gameId,
      steamAppID: gameDetails.info?.steamAppID,
      nom: gameDetails.info?.title || nomJeu,
      prixActuel: steamDeals.length > 0 ? parseFloat(steamDeals[0].price) : null,
      prixNormal: steamDeals.length > 0 ? parseFloat(steamDeals[0].retailPrice) : null,
      remiseActuelle: steamDeals.length > 0 ? Math.round(parseFloat(steamDeals[0].savings)) : 0,
      meilleurPrix: gameDetails.cheapestPriceEver ? {
        prix: parseFloat(gameDetails.cheapestPriceEver.price),
        date: new Date(gameDetails.cheapestPriceEver.date * 1000).toLocaleDateString('fr-FR')
      } : null,
      deals: steamDeals.slice(0, 10).map(d => ({
        prix: parseFloat(d.price),
        prixNormal: parseFloat(d.retailPrice),
        remise: Math.round(parseFloat(d.savings)),
        timestamp: Date.now() - Math.random() * 180 * 24 * 60 * 60 * 1000 // Simuler des dates
      })).sort((a, b) => a.timestamp - b.timestamp)
    };
    
    cachePrix[cacheKey] = {
      timestamp: Date.now(),
      data: historique
    };
    
    fs.writeFileSync(PRICE_CACHE_FILE, JSON.stringify(cachePrix, null, 2));
    
    return historique;
    
  } catch (e) {
    console.log('⚠️ Erreur historique prix:', e.message);
    return null;
  }
}

function sauvegarderCache() {
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cacheTraductions, null, 2));
  } catch (e) {
    console.error('❌ Erreur sauvegarde:', e.message);
  }
}

setInterval(sauvegarderCache, 30000);

async function traduire(txt) {
  if (!txt || txt.trim() === '') return txt;
  if (cacheTraductions[txt]) return cacheTraductions[txt];
  if (!translator) return txt;
  
  try {
    await new Promise(r => setTimeout(r, 200));
    const result = await translator.translateText(txt, 'en', 'fr');
    const traduit = result.text;
    cacheTraductions[txt] = traduit;
    return traduit;
  } catch (e) {
    return txt;
  }
}

async function traduireJeu(j) {
  const [desc, ...genres] = await Promise.all([
    traduire(j.description),
    ...j.genre.map(g => traduire(g))
  ]);
  
  return {
    ...j,
    steamAppId: j.steamId,
    descOrig: j.description,
    description: desc,
    genreOrig: j.genre,
    genre: genres
  };
}

async function chargerJeux() {
  console.log('🌐 Vérification de l\'API...');
  const { data } = await axios.get('https://fluxyrepacks.xyz/api/games', {
    timeout: 15000
  });
  
  const jeuxAPI = data.data.games;
  console.log(`📊 Total de jeux : ${jeuxAPI.length}`);
  
  let jeuxEnCache = [];
  if (fs.existsSync(GAMES_CACHE_FILE)) {
    jeuxEnCache = JSON.parse(fs.readFileSync(GAMES_CACHE_FILE, 'utf8'));
    console.log(`📦 Jeux en cache : ${jeuxEnCache.length}`);
  }
  
  const idsEnCache = new Set(jeuxEnCache.map(j => j._id));
  const nouveauxJeux = jeuxAPI.filter(j => !idsEnCache.has(j._id));
  
  if (nouveauxJeux.length === 0) {
    console.log('✅ Cache à jour !');
    return jeuxEnCache;
  }
  
  console.log(`🆕 ${nouveauxJeux.length} nouveaux jeux`);
  
  const nouveauxJeuxTraduits = [];
  for (let i = 0; i < nouveauxJeux.length; i++) {
    const jeu = nouveauxJeux[i];
    console.log(`🔄 ${i + 1}/${nouveauxJeux.length}: ${jeu.name}`);
    
    try {
      const jeuTrad = await traduireJeu(jeu);
      nouveauxJeuxTraduits.push(jeuTrad);
      
      if ((i + 1) % 5 === 0) {
        const tousLesJeux = [...jeuxEnCache, ...nouveauxJeuxTraduits];
        fs.writeFileSync(GAMES_CACHE_FILE, JSON.stringify(tousLesJeux, null, 2));
        sauvegarderCache();
      }
    } catch (e) {
      nouveauxJeuxTraduits.push({...jeu, descOrig: jeu.description, genreOrig: jeu.genre});
    }
  }
  
  const tousLesJeux = [...jeuxEnCache, ...nouveauxJeuxTraduits];
  fs.writeFileSync(GAMES_CACHE_FILE, JSON.stringify(tousLesJeux, null, 2));
  sauvegarderCache();
  console.log(`✅ Total : ${tousLesJeux.length} jeux`);
  
  return tousLesJeux;
}

app.get('/', async (req, res) => {
  try {
    const jeux = await chargerJeux();
    res.render('index', { jeux, error: null, recherche: null });
  } catch (e) {
    console.error('❌ Erreur:', e.message);
    res.render('index', { jeux: [], error: `Erreur: ${e.message}`, recherche: null });
  }
});

app.get('/recherche', async (req, res) => {
  try {
    const q = req.query.q?.toLowerCase() || '';
    const jeux = await chargerJeux();
    
    const resultats = q ? jeux.filter(j => 
      j.name.toLowerCase().includes(q) ||
      j.description.toLowerCase().includes(q) ||
      j.genre.some(g => g.toLowerCase().includes(q))
    ) : jeux;
    
    res.render('index', { jeux: resultats, error: null, recherche: q });
  } catch (e) {
    res.render('index', { jeux: [], error: 'Erreur recherche', recherche: '' });
  }
});

app.get('/genre/:genre', async (req, res) => {
  try {
    const genre = req.params.genre;
    const jeux = await chargerJeux();
    const resultats = jeux.filter(j => 
      j.genreOrig.some(g => g.toLowerCase() === genre.toLowerCase())
    );
    
    res.render('index', { jeux: resultats, error: null, recherche: null, genreFiltre: genre });
  } catch (e) {
    res.render('index', { jeux: [], error: 'Erreur filtre', recherche: null });
  }
});

app.get('/top', async (req, res) => {
  try {
    const jeux = await chargerJeux();
    const top = [...jeux].sort((a, b) => b.downloads - a.downloads);
    res.render('index', { jeux: top, error: null, recherche: null, top: true });
  } catch (e) {
    res.render('index', { jeux: [], error: 'Erreur top', recherche: null });
  }
});

app.get('/multijoueur', async (req, res) => {
  try {
    const jeux = await chargerJeux();
    const multi = jeux.filter(j => j.isOnline);
    res.render('index', { jeux: multi, error: null, recherche: null, multi: true });
  } catch (e) {
    res.render('index', { jeux: [], error: 'Erreur multi', recherche: null });
  }
});

app.get('/api/prix/:steamAppId/:nomJeu', async (req, res) => {
  try {
    const { steamAppId, nomJeu } = req.params;
    
    const [prixActuel, historique] = await Promise.all([
      getPrixSteam(steamAppId),
      getHistoriquePrix(decodeURIComponent(nomJeu), steamAppId)
    ]);
    
    res.json({
      success: true,
      prixActuel,
      historique
    });
  } catch (e) {
    res.json({
      success: false,
      error: e.message
    });
  }
});

app.get('/jeu/:id', async (req, res) => {
  try {
    const jeux = await chargerJeux();
    const jeu = jeux.find(j => j._id === req.params.id);
    
    if (!jeu) {
      return res.status(404).send('Jeu non trouvé');
    }
    
    res.render('jeu', { jeu });
  } catch (e) {
    console.error('Erreur:', e.message);
    res.status(500).send('Erreur');
  }
});

app.listen(PORT, () => {
  console.log(`🚀 FluxyCracks.fr sur http://localhost:${PORT}`);
  console.log('📦 Traductions:', Object.keys(cacheTraductions).length);
  console.log('💰 Prix en cache:', Object.keys(cachePrix).length);
  
  chargerJeux().then(() => {
    console.log('✅ Prêt !');
  }).catch(e => {
    console.error('⚠️ Erreur:', e.message);
  });
});