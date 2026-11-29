// Lightweight NLP: Slang normalization + whole-word & fuzzy intent scoring

const INTENT_LEXICON = {
  aadhaar_address: {
    exact: [
      "aadhaar",
      "aadhar",
      "adhar",
      "ఆధార్",
      "ఆదార్",
      "uidai",
      "address",
      "అడ్రస్",
      "చిరునామా",
      "chirunama",
      "current bill",
      "కరెంట్ బిల్లు",
      "house shift",
      "ఇల్లు మారాము",
      "rent house",
    ],
    slang: [
      "address marchali",
      "address change",
      "ఇంటి అడ్రస్",
      "అడ్రస్ మార్చాలి",
      "కరెంట్ బిల్",
      "అడ్రెస్",
      "ooru maramu",
      "ఊరు మారాము",
    ],
  },
  income_cert: {
    exact: [
      "income",
      "ఇన్కమ్",
      "ఇన్కం",
      "ఆదాయం",
      "ఆదాయ",
      "aadayam",
      "scholarship",
      "స్కాలర్‌షిప్",
      "fee reimbursement",
      "ఫీజు రీయింబర్స్‌మెంట్",
      "salary",
      "శాలరీ",
      "జీతం",
    ],
    slang: [
      "aadayam certificate",
      "ఆదాయ ధృవీకరణ",
      "income paper",
      "కాలేజ్ కోసం",
      "చదువు కోసం",
      "dabbu certificate",
      "సాలరీ స్లిప్",
    ],
  },
  caste_cert: {
    exact: [
      "caste",
      "క్యాస్ట్",
      "కాస్ట్",
      "కులం",
      "కుల",
      "kulam",
      "kula",
      "community",
      "కమ్యూనిటీ",
      "integrated",
      "tc",
      "టీసీ",
      "study certificate",
    ],
    slang: [
      "కుల ధృవీకరణ",
      "కులం సర్టిఫికెట్",
      "caste paper",
      "bc certificate",
      "sc certificate",
      "st certificate",
      "oc certificate",
      "ebc certificate",
      "కుల పత్రం",
    ],
  },
  ration_add: {
    exact: [
      "ration",
      "రేషన్",
      "rice card",
      "రైస్ కార్డు",
      "బియ్యం కార్డు",
      "biyyam",
      "white card",
      "తెల్ల కార్డు",
      "tella card",
      "peru add",
      "పేరు చేర్చాలి",
      "పేరు ఎక్కించాలి",
    ],
    slang: [
      "బియ్యం కార్డ్",
      "రేషన్ కార్డ్",
      "కొత్త పేరు",
      "పిల్లల పేరు",
      "భార్య పేరు",
      "pelli ayindi",
      "పెళ్లి అయింది",
      "peru ekkichali",
      "పేరు యాడ్",
      "card lo peru",
    ],
  },
};

function editDistance(a, b) {
  const dp = Array.from({ length: a.length + 1 }, () =>
    Array(b.length + 1).fill(0),
  );
  for (let i = 0; i <= a.length; i++) dp[i][0] = i;
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;

  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
    }
  }
  return dp[a.length][b.length];
}

function normalizeText(text = "") {
  return text
    .toLowerCase()
    .replace(/[-.,?!'"`()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isLatin(str) {
  return /^[a-z0-9\s]+$/.test(str);
}

function detectIntentNLP(transcript = "") {
  const clean = normalizeText(transcript);
  if (!clean) return { serviceId: null, confidence: 0, matchedTerms: [] };

  const tokens = clean.split(" ");
  const padded = ` ${clean} `;
  let best = { serviceId: null, confidence: 0, matchedTerms: [] };

  for (const [serviceId, terms] of Object.entries(INTENT_LEXICON)) {
    let score = 0;
    const matchedTerms = [];
    const matchedTokens = new Set();

    for (const phrase of [...terms.exact, ...terms.slang]) {
      let hit = false;

      if (isLatin(phrase)) {
        // Strict whole-word or whole-phrase boundary match for English/Tenglish
        hit = phrase.includes(" ")
          ? padded.includes(` ${phrase} `)
          : tokens.includes(phrase);
      } else {
        // Substring match for Telugu script (handles suffixes like ఆధార్‌లో, కార్డులో)
        hit = clean.includes(phrase);
      }

      if (hit) {
        score += phrase.includes(" ") ? 3 : 2;
        matchedTerms.push(phrase);
        if (!phrase.includes(" ")) matchedTokens.add(phrase);
      }
    }

    // Fuzzy match only unmatched English tokens (length >= 5) to catch STT typos
    for (const token of tokens) {
      if (token.length < 5 || !isLatin(token) || matchedTokens.has(token))
        continue;
      for (const kw of terms.exact) {
        if (
          !kw.includes(" ") &&
          kw.length >= 5 &&
          isLatin(kw) &&
          !matchedTokens.has(kw)
        ) {
          if (editDistance(token, kw) <= 1) {
            score += 1.5;
            matchedTerms.push(`${token}~${kw}`);
            matchedTokens.add(token);
            break;
          }
        }
      }
    }

    if (score > best.confidence) {
      best = { serviceId, confidence: score, matchedTerms };
    }
  }

  return best;
}

module.exports = { detectIntentNLP, normalizeText };
