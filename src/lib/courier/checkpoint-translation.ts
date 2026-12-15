/**
 * Zero-cost client/server dictionary and pattern translator for standard non-English
 * courier checkpoint descriptions (primarily DPD Germany/EU, French, Dutch),
 * allowing English display & status classification without TrackingMore translation credits.
 */

const EXACT_PHRASE_MAP: Record<string, string> = {
  // DPD Germany / Austria / Switzerland
  'bestellung erstellt': 'Order created',
  'auftrag erteilt': 'Order placed',
  'wir haben die daten zu ihrem paket erhalten': 'We have received the details of your package.',
  'wir haben die auftragsdaten erhalten': 'We have received the order data.',
  'auftragsdaten ubermittelt': 'Order data transmitted.',
  'auftragsdaten übermittelt': 'Order data transmitted.',
  'elektronische auftragsdaten erhalten': 'Electronic order data received.',
  'elektronische sendungsdaten erhalten': 'Electronic shipment data received.',
  'wir tauschen intern daten aus': 'We exchange data internally.',
  'an dpd ubergeben': 'Handed over to DPD.',
  'an dpd übergeben': 'Handed over to DPD.',
  'paket an dpd ubergeben': 'Handed over to DPD.',
  'paket an dpd übergeben': 'Handed over to DPD.',
  'abgeholt': 'Picked up.',
  'paket wurde abgeholt': 'Parcel picked up.',
  'vom absender abgeholt': 'Picked up from sender.',
  'im paketzentrum': 'At parcel sorting center.',
  'im paketsortierzentrum': 'At parcel sorting center.',
  'im paketzustellzentrum': 'At parcel delivery center.',
  'im zustellzentrum': 'At delivery center.',
  'im zustellzentrum eingetroffen': 'Arrived at parcel delivery center.',
  'ankunft im paketzustellzentrum': 'Arrived at parcel delivery center.',
  'im zieldepot eingetroffen': 'Arrived at destination depot.',
  'erfolgreich im zieldepot eingetroffen': 'Arrived at destination depot.',
  'im depot eingetroffen': 'Arrived at depot.',
  'ankunft im depot': 'Arrived at depot.',
  'hat das paketzentrum verlassen': 'Departed from parcel center.',
  'paketzentrum verlassen': 'Departed from parcel center.',
  'hat das depot verlassen': 'Departed from depot.',
  'depot verlassen': 'Departed from depot.',
  'unterwegs': 'In transit.',
  'paket unterwegs': 'Parcel in transit.',
  'auf dem transportweg': 'In transit.',
  'sendung ist unterwegs': 'Shipment is in transit.',
  'ihr paket ist unterwegs': 'Your package is in transit.',
  'in zustellung': 'Out for delivery.',
  'in der zustellung': 'Out for delivery.',
  'ihr paket ist in der zustellung': 'Your package is out for delivery.',
  'heute in zustellung': 'Out for delivery today.',
  'sendung befindet sich in der zustellung': 'Out for delivery.',
  'auf das zustellfahrzeug geladen': 'Loaded on delivery vehicle.',
  'in das zustellfahrzeug geladen': 'Loaded on delivery vehicle.',
  'abholbereit': 'Available for pickup.',
  'bereit zur abholung': 'Available for pickup.',
  'im paketshop abholbereit': 'Available for pickup at ParcelShop.',
  'zur abholung im paketshop bereit': 'Available for pickup at ParcelShop.',
  'im pickup paketshop abgegeben': 'Delivered to Pickup ParcelShop.',
  'im paketshop zugestellt': 'Delivered to ParcelShop.',
  'zugestellt': 'Delivered.',
  'erfolgreich zugestellt': 'Delivered.',
  'paket zugestellt': 'Parcel delivered.',
  'sendung wurde zugestellt': 'Shipment delivered.',
  'an empfanger zugestellt': 'Delivered to recipient.',
  'an empfänger zugestellt': 'Delivered to recipient.',
  'an den empfanger zugestellt': 'Delivered to recipient.',
  'an den empfänger zugestellt': 'Delivered to recipient.',
  'empfanger nicht angetroffen': 'Recipient not available.',
  'empfänger nicht angetroffen': 'Recipient not available.',
  'empfanger war nicht anwesend': 'Recipient not available.',
  'empfänger war nicht anwesend': 'Recipient not available.',
  'zustellung nicht moglich': 'Delivery attempt unsuccessful.',
  'zustellung nicht möglich': 'Delivery attempt unsuccessful.',
  'zustellung fehlgeschlagen': 'Delivery attempt unsuccessful.',
  'annahme verweigert': 'Delivery refused by recipient.',
  'annahme durch empfanger verweigert': 'Delivery refused by recipient.',
  'annahme durch empfänger verweigert': 'Delivery refused by recipient.',
  'adresse nicht gefunden': 'Recipient address not found.',
  'adresse fehlerhaft': 'Incorrect recipient address.',
  'empfangeradresse unvollstandig': 'Incomplete recipient address.',
  'empfängeradresse unvollständig': 'Incomplete recipient address.',
  'lagernd im zustellzentrum': 'Held at delivery depot.',
  'lagernd im depot': 'Held at depot.',
  'verzogerung beim transport': 'Transit delay.',
  'verzögerung beim transport': 'Transit delay.',
  'zollabfertigung': 'Customs clearance in progress.',
  'in der zollabfertigung': 'Customs clearance in progress.',
  'zollfreigabe': 'Customs clearance completed.',
  'verzollung abgeschlossen': 'Customs clearance completed.',
  'vom zoll freigegeben': 'Released by customs.',
  'rucksendung': 'Returning to sender.',
  'rücksendung': 'Returning to sender.',
  'rucksendung an absender': 'Returning to sender.',
  'rücksendung an absender': 'Returning to sender.',
  'paket wird an den absender zuruckgesandt': 'Parcel is being returned to sender.',
  'paket wird an den absender zurückgesandt': 'Parcel is being returned to sender.',
  'an den absender zuruckgesandt': 'Returned to sender.',
  'an den absender zurückgesandt': 'Returned to sender.',
  'an absender zugestellt': 'Returned to sender.',

  // French (DPD FR / Amazon FR / Chronopost)
  'commande creee': 'Order created',
  'commande créée': 'Order created',
  'colis pris en charge': 'Parcel picked up.',
  "en cours d'acheminement": 'In transit.',
  'colis en transit': 'In transit.',
  'en cours de livraison': 'Out for delivery.',
  'livre': 'Delivered.',
  'livré': 'Delivered.',
  'colis livre': 'Parcel delivered.',
  'colis livré': 'Parcel delivered.',
  'disponible en point relais': 'Available for pickup at pickup point.',

  // Dutch (DPD NL / PostNL)
  'pakket is aangemeld': 'Shipment pre-advised.',
  'zending aangemeld': 'Shipment pre-advised.',
  'onderweg': 'In transit.',
  'pakket is onderweg': 'In transit.',
  'chauffeur is onderweg': 'Out for delivery.',
  'bezorgd': 'Delivered.',
  'pakket is bezorgd': 'Parcel delivered.',
};

interface PatternRule {
  pattern: RegExp;
  replace: (match: RegExpMatchArray) => string;
}

const PATTERN_RULES: PatternRule[] = [
  {
    pattern: /^zugestellt\s+an\s+(.+?)\.?$/i,
    replace: (m) => `Delivered to ${m[1].trim()}.`,
  },
  {
    pattern: /^(?:abgegeben\s+beim?\s+nachbarn|beim?\s+nachbarn\s+abgegeben)(?:\s*[:\-]\s*(.+?))?\.?$/i,
    replace: (m) => (m[1]?.trim() ? `Delivered to neighbor (${m[1].trim()}).` : 'Delivered to neighbor.'),
  },
  {
    pattern: /^im\s+paketzustellzentrum\s+(.+?)\.?$/i,
    replace: (m) => `At parcel delivery center (${m[1].trim()}).`,
  },
  {
    pattern: /^im\s+paketzentrum\s+(.+?)\.?$/i,
    replace: (m) => `At parcel sorting center (${m[1].trim()}).`,
  },
  {
    pattern: /^im\s+depot\s+(.+?)\.?$/i,
    replace: (m) => `At depot (${m[1].trim()}).`,
  },
  {
    pattern: /^(?:ihr\s+paket\s+ist\s+)?unterwegs\s+(?:nach|zu|zum|zur)\s+(.+?)\.?$/i,
    replace: (m) => `In transit to ${m[1].trim()}.`,
  },
  {
    pattern: /^auf\s+dem\s+weg\s+(?:zum|zur|ins|in\s+das)\s+(.+?)\.?$/i,
    replace: (m) => `On the way to ${m[1].trim()}.`,
  },
  {
    pattern: /^im\s+paketshop\s+(.+?)\s+abholbereit\.?$/i,
    replace: (m) => `Available for pickup at ParcelShop ${m[1].trim()}.`,
  },
];

function normalizeLookupKey(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '');
}

/**
 * Translates known non-English courier checkpoint phrases into clear English
 * with zero external API calls. Unmatched text is returned unchanged.
 */
export function translateCarrierCheckpointText(text: string | null | undefined): string {
  if (!text) return '';
  const trimmed = String(text).trim();
  if (!trimmed) return '';

  const lookup = normalizeLookupKey(trimmed);
  const exact = EXACT_PHRASE_MAP[lookup];
  if (exact) {
    return exact;
  }

  for (const rule of PATTERN_RULES) {
    const match = trimmed.match(rule.pattern);
    if (match) {
      return rule.replace(match);
    }
  }

  return trimmed;
}
