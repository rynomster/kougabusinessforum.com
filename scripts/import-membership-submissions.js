#!/usr/bin/env node

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const dns = require('node:dns/promises');
const net = require('node:net');

const API_KEY = process.env.FORMSUBMIT_API_KEY;
const REPO_ROOT = path.resolve(__dirname, '..');
const TRACKING_FILE = path.join(REPO_ROOT, 'membership-intake', 'processed-submissions.json');
const DIRECTORY_FILE = path.join(REPO_ROOT, 'directory.json');
const LOGO_DIR = path.join(REPO_ROOT, 'images', 'members');
const MAX_LOGO_BYTES = 5 * 1024 * 1024;

const CATEGORY_MAP = {
  professional: 'professional',
  services: 'services',
  retail: 'retail',
  hospitality: 'tourism',
  construction: 'construction',
  manufacturing: 'other',
  agriculture: 'agriculture',
  education: 'education',
  healthcare: 'health',
  other: 'other'
};

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

function clean(value, maxLength = 500) {
  return String(value || '').trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, maxLength);
}

function slugify(value) {
  return clean(value, 120)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'business';
}

function fingerprintFor(submission, data) {
  const submittedAt = submission.submitted_at?.date || submission.submitted_at || '';
  const identity = [
    submission.form_url || '',
    submittedAt,
    clean(data.business_name || data.businessName, 180).toLowerCase()
  ].join('|');
  return crypto.createHash('sha256').update(identity).digest('hex');
}

function isPrivateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19));
  }

  if (net.isIPv6(address)) {
    const normalized = address.toLowerCase();
    return normalized === '::' || normalized === '::1' ||
      normalized.startsWith('fc') || normalized.startsWith('fd') ||
      normalized.startsWith('fe8') || normalized.startsWith('fe9') ||
      normalized.startsWith('fea') || normalized.startsWith('feb') ||
      normalized.startsWith('::ffff:127.') || normalized.startsWith('::ffff:10.') ||
      normalized.startsWith('::ffff:192.168.');
  }

  return true;
}

async function validateLogoUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('The provided logo URL is invalid.');
  }

  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new Error('Logo URLs must use HTTPS and must not include credentials or a custom port.');
  }

  const hostname = url.hostname.toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal') || net.isIP(hostname)) {
    throw new Error('The provided logo host is not publicly accessible.');
  }

  const addresses = await dns.lookup(hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error('The provided logo host did not resolve to a public address.');
  }

  return url;
}

async function readBoundedResponse(response, maxBytes) {
  const announcedLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(announcedLength) && announcedLength > maxBytes) {
    throw new Error('The provided logo is larger than 5 MB.');
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maxBytes) {
      response.body.cancel().catch(() => {});
      throw new Error('The provided logo is larger than 5 MB.');
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

async function downloadLogo(logoUrl, slug, suffix) {
  const url = await validateLogoUrl(logoUrl);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`Logo download returned HTTP ${response.status}.`);

  const contentType = (response.headers.get('content-type') || '').split(';')[0].toLowerCase();
  const extensions = {
    'image/png': { ext: 'png', signature: buffer => buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
    'image/jpeg': { ext: 'jpg', signature: buffer => buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff },
    'image/webp': { ext: 'webp', signature: buffer => buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP' }
  };
  const format = extensions[contentType];
  if (!format) throw new Error('Logo URL must return a PNG, JPG or WebP image.');

  const bytes = await readBoundedResponse(response, MAX_LOGO_BYTES);
  if (!format.signature(bytes)) throw new Error('The downloaded logo does not match its declared image type.');

  await fs.mkdir(LOGO_DIR, { recursive: true });
  const fileName = `${slug}-${suffix}.${format.ext}`;
  await fs.writeFile(path.join(LOGO_DIR, fileName), bytes, { flag: 'wx' }).catch(async error => {
    if (error.code !== 'EEXIST') throw error;
    await fs.writeFile(path.join(LOGO_DIR, fileName), bytes);
  });
  return `images/members/${fileName}`;
}

function locationValue(value) {
  const normalized = clean(value, 80).toLowerCase();
  const mapped = {
    'jeffreys bay': 'jeffreys-bay',
    'humansdorp': 'humansdorp',
    'st. francis bay': 'st-francis-bay',
    'st francis bay': 'st-francis-bay',
    'kouga-wide': 'kouga-wide',
    'kouga-wide / other': 'kouga-wide'
  };
  return mapped[normalized] || slugify(normalized);
}

function normalizeBusinessName(value) {
  return clean(value, 180).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function normalizeWebsite(value) {
  return clean(value, 2048).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
}

function findMatchingListing(listings, business) {
  const name = normalizeBusinessName(business.name);
  const website = normalizeWebsite(business.website);
  return listings.find(listing =>
    normalizeBusinessName(listing.name) === name ||
    (website && normalizeWebsite(listing.website) === website)
  );
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function fetchSubmissions() {
  const response = await fetch(`https://formsubmit.co/api/get-submissions/${encodeURIComponent(API_KEY)}`, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error(`FormSubmit API returned HTTP ${response.status}.`);
  const payload = await response.json();
  if (payload.success !== true || !Array.isArray(payload.submissions)) {
    throw new Error('FormSubmit API returned an unexpected response.');
  }
  return payload.submissions;
}

async function main() {
  if (!API_KEY) throw new Error('Set the FORMSUBMIT_API_KEY GitHub Actions secret before running this importer.');

  const [submissions, tracking, directory] = await Promise.all([
    fetchSubmissions(),
    readJson(TRACKING_FILE, { fingerprints: [] }),
    readJson(DIRECTORY_FILE, { listings: [] })
  ]);

  const processed = new Set(tracking.fingerprints || []);
  const newFingerprints = [];
  let imported = 0;
  const listings = Array.isArray(directory.listings) ? directory.listings : [];
  const existingIds = listings
    .map(listing => Number.parseInt(listing.id, 10))
    .filter(Number.isFinite);
  let nextId = Math.max(1000, ...existingIds) + 1;

  for (const submission of submissions) {
    const data = submission.form_data || {};
    if (data.form_type !== 'membership_2027') continue;

    const name = clean(data.business_name || data.businessName, 180);
    const email = clean(data.email, 254);
    const consent = clean(data.directory_consent, 10).toLowerCase();
    if (!name || !email || consent !== 'yes') {
      console.warn('Skipped a 2027 membership submission with missing required import fields or directory consent.');
      continue;
    }

    const fingerprint = fingerprintFor(submission, data);
    if (processed.has(fingerprint)) continue;

    const suffix = fingerprint.slice(0, 8);
    const logoUrl = clean(data.logo_url, 2048);
    let logoPath = '';
    if (logoUrl) {
      logoPath = await downloadLogo(logoUrl, slugify(name), suffix);
    }

    const business = {
      name,
      category: CATEGORY_MAP[clean(data.category, 40).toLowerCase()] || 'other',
      location: locationValue(data.location),
      description: clean(data.description, 500),
      website: clean(data.website, 2048)
    };
    const existing = findMatchingListing(listings, business);
    const updatedListing = {
      ...(existing || {}),
      id: existing?.id || String(nextId++),
      name: business.name,
      category: business.category,
      location: business.location,
      verified: false,
      membership_year: '2027',
      source: 'membership_application'
    };
    if (business.description) updatedListing.description = business.description;
    else if (!existing) updatedListing.description = '';
    if (business.website) updatedListing.website = business.website;
    else if (!existing) updatedListing.website = '';
    if (logoPath) updatedListing.logo = logoPath;

    const directoryIndex = listings.findIndex(listing =>
      String(listing.id) === String(updatedListing.id) || findMatchingListing([listing], business)
    );
    if (directoryIndex >= 0) listings[directoryIndex] = updatedListing;
    else listings.push(updatedListing);

    newFingerprints.push(fingerprint);
    imported += 1;
  }

  if (newFingerprints.length) {
    await fs.mkdir(path.dirname(TRACKING_FILE), { recursive: true });
    await fs.writeFile(DIRECTORY_FILE, `${JSON.stringify({ ...directory, listings }, null, 2)}\n`);
    const fingerprints = [...processed, ...newFingerprints].sort();
    await fs.writeFile(TRACKING_FILE, `${JSON.stringify({ fingerprints }, null, 2)}\n`);
  }

  console.log(`Prepared ${imported} 2027 directory change(s) for review.`);
}

main().catch(error => fail(error.message));
