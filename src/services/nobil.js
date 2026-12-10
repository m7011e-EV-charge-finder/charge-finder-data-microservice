import { config } from '../config.js';

function parseCoordinates(positionStr) {
  if (typeof positionStr !== 'string') return null;
  const match = positionStr.match(/\(([^,]+),\s*([^)]+)\)/);
  if (!match) return null;

  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (Number.isNaN(lat) || Number.isNaN(lng)) return null;

  return [lng, lat]; // GeoJSON [longitude, latitude]
}

function normalizeConnectorName(trans) {
  if (!trans) return null;
  const cleaned = String(trans).trim();
  const lower = trans.toLowerCase();
  if (lower.includes('ccs') || lower.includes('combo')) return 'CCS';
  if (lower.includes('type 2') || lower.includes('type2')) return 'Type 2';
  if (lower.includes('chademo')) return 'CHAdeMO';
  if (lower.includes('tesla')) return 'Tesla';
  if (lower.includes('schuko')) return 'Schuko';
  if (lower.includes('type 1') || lower.includes('type1') || lower.includes('j1772')) return 'Type 1';
  return cleaned;
}

function normalizePaymentMethod(trans) {
  if (!trans) return null;
  const cleaned = String(trans).trim();
  const lower = cleaned.toLowerCase();

  if (lower.includes('free') || lower.includes('gratis')) return 'Free';
  if (
    lower.includes('app') ||
    lower.includes('sms') ||
    lower.includes('mobile') ||
    lower.includes('mobil') ||
    lower.includes('phone')
    ) {
      return 'App';
  }
  if (lower.includes('rfid') || lower.includes('tag') || lower.includes('key') || lower.includes('brikke')) return 'RFID';
  if (lower.includes('card') || lower.includes('credit') || lower.includes('debit') || lower.includes('kort')) return 'Card';
  return cleaned;
}

function parsePowerKw(value) {
  if (!value) return 0;
  const str = String(value);

  // Match explicit kW (e.g. "150 kW", "22,0 kW", "50kW")
  const kwMatch = str.match(/(\d+(?:[.,]\d+)?)\s*kW/i);
  if (kwMatch) return Number(kwMatch[1].replace(',', '.'));

  // Fallback for "230V 1-phase max 16A" / "400V 3-phase max 32A"
  const vMatch = str.match(/(\d+)\s*V/i);
  const aMatch = str.match(/(\d+)\s*A/i);
  if (vMatch && aMatch) {
    const volts = Number(vMatch[1]);
    const amps = Number(aMatch[1]);
    const isThreePhase = /3[-\s]?phase/i.test(str);
    const watts = isThreePhase
      ? (volts >= 380 ? Math.sqrt(3) * volts * amps : 3 * volts * amps)
      : volts * amps;
    return Math.round((watts / 1000) * 10) / 10;
  }

  return 0;
}

function isAttributeLeaf(entry) {
  return (
    entry && typeof entry === 'object' && ('trans' in entry || 'attrval' in entry || 'attrtypeid' in entry));
}

function extractConnectors(connDict) {
  if (!connDict || typeof connDict !== 'object') return [];
  // Only treat as flat connector if "4" or "5" is an attribute object, not connector #4/#5
  if (isAttributeLeaf(connDict['4']) || isAttributeLeaf(connDict['5'])) {
    return [connDict];
  }
  return Object.values(connDict).filter((c) => c && typeof c === 'object');
}

function extractStationAttributes(stDict) {
  if (!stDict || typeof stDict !== 'object') return [];
  if (isAttributeLeaf(stDict)) return [stDict];
  return Object.values(stDict).filter((entry) => entry && typeof entry === 'object');
}

export function normalizeStation(raw) {
  const csmd = raw?.csmd;
  if (!csmd?.International_id || csmd.Active === false) return null;

  const coords = parseCoordinates(csmd.Position);
  const connectorEntries = extractConnectors(raw?.attr?.conn);

  const connectorSet = new Set();
  let maxPowerKw = 0;

  for (const conn of connectorEntries) {
    const label = normalizeConnectorName(conn?.['4']?.trans);
    if (label) connectorSet.add(label);

    const kw = parsePowerKw(conn?.['5']?.trans || conn?.['5']?.attrval);
    if (kw > maxPowerKw) maxPowerKw = kw;
  }

  let open24h = null;
  const paymentSet = new Set();
  let isCompanyOnly = false;
  let availabilityLabel = '';

  for (const conn of connectorEntries) {
    const label = normalizeConnectorName(conn?.['4']?.trans);
    if (label) connectorSet.add(label);

    const kw = parsePowerKw(conn?.['5']?.trans || conn?.['5']?.attrval);
    if (kw > maxPowerKw) maxPowerKw = kw;

    // NOBIL v3 stores connector payment method under attribute "19"
    const connPayRaw = conn?.['19']?.trans || conn?.['19']?.attrval;
    if (connPayRaw) {
      // Split combined strings like "Cellular phone and Charging card" or comma-separated lists
      const parts = String(connPayRaw)
        .split(/\s*(?:,|\/|\band\b|\boch\b)\s*/i)
        .filter(Boolean);
      for (const part of parts) {
        const pay = normalizePaymentMethod(part);
        if (pay) paymentSet.add(pay);
      }
    }
  }

  for (const attr of extractStationAttributes(raw?.attr?.st)) {
    const typeId = String(attr.attrtypeid ?? '');
    const attrName = String(attr.attrname ?? '').toLowerCase();
    const label = String(attr.trans || attr.attrval || '').trim();
    const lower = label.toLowerCase();

    if (typeId === '24' || /24\s*h|24\/7/i.test(attrName)) {
      if (lower === 'yes' || lower === 'true' || lower === 'ja' || lower.includes('24')) {
        open24h = true;
      } else if (lower === 'no' || lower === 'false' || lower === 'nei' || lower === 'nej') {
        open24h = false;
      }
    } else if (/payment/i.test(attrName)) {
      const pay = normalizePaymentMethod(label);
      if (pay) paymentSet.add(pay);
    } else if (typeId === '2' || /availability|access|user/i.test(attrName)) {
      if (!availabilityLabel && label) availabilityLabel = label;
      if (
        lower.includes('company') ||
        lower.includes('employee') ||
        lower.includes('staff') ||
        lower.includes('private') ||
        lower.includes('restricted') ||
        lower.includes('företag') ||
        lower.includes('anställd')
      ) {
        isCompanyOnly = true;
      }
    }
  }

  const street = [csmd.Street?.trim(), csmd.House_number?.trim()]
    .filter(Boolean)
    .join(' ');

  return {
    id: csmd.International_id.trim(),
    name: (csmd.name || 'Unnamed station').trim(),
    city: (csmd.City || '').trim(),
    street,
    zipcode: (csmd.Zipcode || '').trim(),
    countryCode: (csmd.Land_code || '').trim().toUpperCase(),
    location: coords ? { type: 'Point', coordinates: coords } : null,
    connectors: [...connectorSet],
    maxPowerKw,
    numberOfPoints: Number(csmd.Number_charging_points) || 0,
    open24h,
    availabilityLabel,
    paymentMethods: [...paymentSet],
    isCompanyOnly,
    updatedAt: new Date(),
  };
}

export async function fetchNobilStations() {
  const { baseUrl, apiKey, countryCode } = config.nobil;
  if (!apiKey) throw new Error('NOBIL_API_KEY is not set');

  const url = `${baseUrl}/datadump.php?apikey=${encodeURIComponent(apiKey)}&countrycode=${encodeURIComponent(countryCode)}&format=json&file=false`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`NOBIL API responded with ${res.status}`);
  }

  const data = await res.json();
  const stations = Array.isArray(data?.chargerstations) ? data.chargerstations : [];
  return stations.map(normalizeStation).filter(Boolean);
}
