/**
 * Zero-cost client/server dictionary, pattern, and compositional translator for
 * non-English courier checkpoint descriptions (primarily DPD Germany/EU, French,
 * Dutch, Polish, Spanish, Italian, Czech), allowing English display and accurate
 * milestone classification without external translation API credits.
 */

function foldDiacritics(input: string): string {
  return input
    .replace(/ß/g, 'ss')
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function foldGermanDigraphs(input: string): string {
  return foldDiacritics(input)
    .replace(/ae/g, 'a')
    .replace(/oe/g, 'o')
    .replace(/ue/g, 'u');
}

function normalizeLookupKey(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '');
}

const RAW_EXACT_PHRASE_MAP: Record<string, string> = {
  // DPD Germany / Austria / Switzerland (order & handover)
  'bestellung erstellt': 'Order created',
  'auftrag erteilt': 'Order placed',
  'wir haben die daten zu ihrem paket erhalten': 'We have received the details of your package.',
  'wir haben die auftragsdaten erhalten': 'We have received the order data.',
  'auftragsdaten ubermittelt': 'Order data transmitted.',
  'elektronische auftragsdaten erhalten': 'Electronic order data received.',
  'elektronische sendungsdaten erhalten': 'Electronic shipment data received.',
  'wir tauschen intern daten aus': 'We exchange data internally.',
  'an dpd ubergeben': 'Handed over to DPD.',
  'paket an dpd ubergeben': 'Handed over to DPD.',
  'paket ubergeben an dpd': 'Handed over to DPD.',
  'sendung an dpd ubergeben': 'Shipment handed over to DPD.',
  'sendung ubergeben an dpd': 'Shipment handed over to DPD.',
  'an den paketdienst ubergeben': 'Handed over to courier.',
  'abgeholt': 'Picked up.',
  'paket abgeholt': 'Parcel picked up.',
  'paket wurde abgeholt': 'Parcel picked up.',
  'vom absender abgeholt': 'Picked up from sender.',
  'sendung wurde vom absender abgeholt': 'Shipment picked up from sender.',

  // Hub / Sorting / Delivery centers & Transit
  'im paketzentrum': 'At parcel sorting center.',
  'im paketsortierzentrum': 'At parcel sorting center.',
  'im paketzustellzentrum': 'At parcel delivery center.',
  'im zustellzentrum': 'At delivery center.',
  'im paketzentrum eingegangen': 'Arrived at parcel sorting center.',
  'ihr paket ist im paketzentrum eingegangen': 'Your package arrived at parcel sorting center.',
  'im paketzustellzentrum eingegangen': 'Arrived at parcel delivery center.',
  'ihr paket ist im paketzustellzentrum eingegangen': 'Your package arrived at parcel delivery center.',
  'im zustellzentrum eingetroffen': 'Arrived at parcel delivery center.',
  'ankunft im paketzustellzentrum': 'Arrived at parcel delivery center.',
  'ankunft im paketzentrum': 'Arrived at parcel sorting center.',
  'im zieldepot eingetroffen': 'Arrived at destination depot.',
  'erfolgreich im zieldepot eingetroffen': 'Arrived at destination depot.',
  'im depot eingetroffen': 'Arrived at depot.',
  'im depot eingegangen': 'Arrived at depot.',
  'ankunft im depot': 'Arrived at depot.',
  'paket wurde im depot sortiert': 'Parcel sorted at depot.',
  'im depot sortiert': 'Sorted at depot.',
  'im paketzentrum sortiert': 'Sorted at parcel center.',
  'hat das paketzentrum verlassen': 'Departed from parcel sorting center.',
  'paketzentrum verlassen': 'Departed from parcel sorting center.',
  'hat das paketzustellzentrum verlassen': 'Departed from parcel delivery center.',
  'hat das depot verlassen': 'Departed from depot.',
  'depot verlassen': 'Departed from depot.',
  'unterwegs': 'In transit.',
  'paket unterwegs': 'Parcel in transit.',
  'auf dem transportweg': 'In transit.',
  'sendung ist unterwegs': 'Shipment is in transit.',
  'ihr paket ist unterwegs': 'Your package is in transit.',
  'ihr paket ist unterwegs ins paketzustellzentrum': 'Your package is in transit to parcel delivery center.',
  'unterwegs ins paketzustellzentrum': 'In transit to parcel delivery center.',
  'ihr paket ist unterwegs zum paketzustellzentrum': 'Your package is in transit to parcel delivery center.',
  'ihr paket ist unterwegs ins paketzentrum': 'Your package is in transit to parcel sorting center.',
  'unterwegs ins paketzentrum': 'In transit to parcel sorting center.',
  'ihr paket ist unterwegs zum paketzentrum': 'Your package is in transit to parcel sorting center.',
  'ihr paket ist unterwegs zum zustellzentrum': 'Your package is in transit to delivery center.',
  'paket wird weitergeleitet': 'Parcel is being forwarded.',
  'im transitland eingetroffen': 'Arrived in transit country.',
  'paket hat das ursprungsland verlassen': 'Parcel departed origin country.',
  'ankunft im zielland': 'Arrived in destination country.',
  'paket ist im zielland eingetroffen': 'Your package arrived in destination country.',
  'paket wird fur den weitertransport vorbereitet': 'Parcel is being prepared for onward transit.',

  // Out for delivery / Rescheduled / Vehicle
  'in zustellung': 'Out for delivery.',
  'in der zustellung': 'Out for delivery.',
  'ihr paket ist in der zustellung': 'Your package is out for delivery.',
  'ihr paket befindet sich in der zustellung': 'Your package is out for delivery.',
  'sendung befindet sich in der zustellung': 'Out for delivery.',
  'heute in zustellung': 'Out for delivery today.',
  'ihr paket wird heute zugestellt': 'Your package is out for delivery today.',
  'paket wird heute zugestellt': 'Parcel is out for delivery today.',
  'auf das zustellfahrzeug geladen': 'Loaded on delivery vehicle.',
  'in das zustellfahrzeug geladen': 'Loaded on delivery vehicle.',
  'auf ein anderes zustellfahrzeug umgeladen': 'Transferred to another delivery vehicle.',
  'paket wird in den nachsten tagen zugestellt': 'Parcel scheduled for delivery in the coming days.',

  // ParcelShop / Pickup
  'abholbereit': 'Available for pickup.',
  'bereit zur abholung': 'Available for pickup.',
  'ihr paket wartet auf abholung': 'Your package is awaiting pickup.',
  'im paketshop abholbereit': 'Available for pickup at ParcelShop.',
  'zur abholung im paketshop bereit': 'Available for pickup at ParcelShop.',
  'ihr paket liegt im pickup paketshop zur abholung bereit': 'Your package is ready for pickup at Pickup ParcelShop.',
  'im pickup paketshop abgegeben': 'Delivered to Pickup ParcelShop.',
  'im paketshop zugestellt': 'Delivered to ParcelShop.',
  'vom empfanger im paketshop abgeholt': 'Picked up by recipient at ParcelShop.',

  // Delivered
  'zugestellt': 'Delivered.',
  'erfolgreich zugestellt': 'Delivered.',
  'paket zugestellt': 'Parcel delivered.',
  'ihr paket wurde zugestellt': 'Your package has been delivered.',
  'ihr paket wurde erfolgreich zugestellt': 'Your package has been delivered.',
  'sendung wurde zugestellt': 'Shipment delivered.',
  'an empfanger zugestellt': 'Delivered to recipient.',
  'an den empfanger zugestellt': 'Delivered to recipient.',
  'empfanger hat abstellgenehmigung erteilt': 'Recipient granted drop-off authorization.',
  'paket am wunschort abgestellt': 'Delivered to requested safe place.',
  'am wunschort abgestellt': 'Delivered to requested safe place.',
  'an einem sicheren ort abgestellt': 'Delivered to a safe place.',

  // Exceptions / Delays / Redirections
  'empfanger nicht angetroffen': 'Recipient not available.',
  'empfanger war nicht anwesend': 'Recipient not available.',
  'der empfanger wurde benachrichtigt': 'Recipient has been notified.',
  'zustellung nicht moglich': 'Delivery attempt unsuccessful.',
  'zustellung fehlgeschlagen': 'Delivery attempt unsuccessful.',
  'ihr paket konnte nicht zugestellt werden': 'Delivery attempt unsuccessful.',
  'ihr paket konnte leider nicht zugestellt werden': 'Delivery attempt unsuccessful.',
  'wir konnten ihr paket nicht zustellen': 'Delivery attempt unsuccessful.',
  'zweiter zustellversuch erfolgt am nachsten werktag': 'Second delivery attempt scheduled for next business day.',
  'zustellung verschoben': 'Delivery rescheduled.',
  'zustelltermin geandert': 'Delivery date changed.',
  'nach wunschort umgeleitet': 'Redirected to requested location.',
  'umleitung beauftragt': 'Redirection requested.',
  'annahme verweigert': 'Delivery refused by recipient.',
  'annahme durch empfanger verweigert': 'Delivery refused by recipient.',
  'annahme nicht moglich': 'Delivery could not be accepted.',
  'adresse nicht gefunden': 'Recipient address not found.',
  'adresse fehlerhaft': 'Incorrect recipient address.',
  'empfangeradresse unvollstandig': 'Incomplete recipient address.',
  'empfanger unbekannt': 'Recipient unknown.',
  'empfanger verzogen': 'Recipient moved.',
  'lagernd im zustellzentrum': 'Held at delivery depot.',
  'lagernd im depot': 'Held at depot.',
  'verzogerung beim transport': 'Transit delay.',
  'verzogerung wegen hoher auslastung': 'Delayed due to high parcel volume.',
  'verzogerung wegen unwetter': 'Delayed due to weather.',
  'verzogerung wegen adresse': 'Delayed due to address issue.',
  'paket beschadigt': 'Parcel damaged.',

  // Customs
  'zollabfertigung': 'Customs clearance in progress.',
  'in der zollabfertigung': 'Customs clearance in progress.',
  'zollfreigabe': 'Customs clearance completed.',
  'verzollung abgeschlossen': 'Customs clearance completed.',
  'exportverzollung abgeschlossen': 'Export customs clearance completed.',
  'importverzollung abgeschlossen': 'Import customs clearance completed.',
  'vom zoll freigegeben': 'Released by customs.',
  'warten auf zollabfertigung': 'Awaiting customs clearance.',

  // Returns
  'rucksendung': 'Returning to sender.',
  'rucksendung an absender': 'Returning to sender.',
  'paket wird an den absender zuruckgesandt': 'Parcel is being returned to sender.',
  'an den absender zuruckgesandt': 'Returned to sender.',
  'an absender zugestellt': 'Returned to sender.',

  // French (DPD FR / Chronopost / Amazon FR)
  'commande creee': 'Order created',
  'colis pris en charge': 'Parcel picked up.',
  "en cours d'acheminement": 'In transit.',
  'colis en transit': 'In transit.',
  'en cours de livraison': 'Out for delivery.',
  'votre colis est en cours de livraison': 'Your package is out for delivery.',
  'livre': 'Delivered.',
  'colis livre': 'Parcel delivered.',
  'votre colis a ete livre': 'Your package has been delivered.',
  'disponible en point relais': 'Available for pickup at pickup point.',
  'livraison echouee': 'Delivery attempt unsuccessful.',
  'destinataire absent': 'Recipient not available.',
  'retour a lexpediteur': 'Returning to sender.',
  "retour a l'expediteur": 'Returning to sender.',

  // Dutch (DPD NL / PostNL)
  'pakket is aangemeld': 'Shipment pre-advised.',
  'zending aangemeld': 'Shipment pre-advised.',
  'onderweg': 'In transit.',
  'pakket is onderweg': 'In transit.',
  'uw pakket is onderweg': 'Your package is in transit.',
  'chauffeur is onderweg': 'Out for delivery.',
  'pakket wordt vandaag bezorgd': 'Parcel is out for delivery today.',
  'bezorgd': 'Delivered.',
  'pakket is bezorgd': 'Parcel delivered.',
  'niet thuis': 'Recipient not available.',
  'afhaalpunt': 'At pickup point.',
  'retour afzender': 'Returning to sender.',

  // Polish (DPD PL)
  'przesylka nadana': 'Shipment handed over.',
  'w drodze': 'In transit.',
  'w doreczeniu': 'Out for delivery.',
  'wydano do doreczenia': 'Out for delivery.',
  'doreczono': 'Delivered.',
  'przesylka doreczona': 'Parcel delivered.',
  'zwrot do nadawcy': 'Returning to sender.',

  // Spanish / Italian (DPD / SEUR / Bartolini)
  'paquete en camino': 'Parcel in transit.',
  'en reparto': 'Out for delivery.',
  'entregado': 'Delivered.',
  'in transito': 'In transit.',
  'in consegna': 'Out for delivery.',
  'consegnato': 'Delivered.',
};

const EXACT_PHRASE_MAP: Record<string, string> = (() => {
  const map: Record<string, string> = {};
  for (const [key, val] of Object.entries(RAW_EXACT_PHRASE_MAP)) {
    map[key] = val;
    map[foldDiacritics(key)] = val;
    map[foldGermanDigraphs(key)] = val;
  }
  return map;
})();

const WEEKDAY_MAP: Record<string, string> = {
  montag: 'Monday',
  dienstag: 'Tuesday',
  mittwoch: 'Wednesday',
  donnerstag: 'Thursday',
  freitag: 'Friday',
  samstag: 'Saturday',
  sonnabend: 'Saturday',
  sonntag: 'Sunday',
  lundi: 'Monday',
  mardi: 'Tuesday',
  mercredi: 'Wednesday',
  jeudi: 'Thursday',
  vendredi: 'Friday',
  samedi: 'Saturday',
  dimanche: 'Sunday',
  maandag: 'Monday',
  dinsdag: 'Tuesday',
  woensdag: 'Wednesday',
  donderdag: 'Thursday',
  vrijdag: 'Friday',
  zaterdag: 'Saturday',
  zondag: 'Sunday',
  lunes: 'Monday',
  martes: 'Tuesday',
  miercoles: 'Wednesday',
  jueves: 'Thursday',
  viernes: 'Friday',
  sabado: 'Saturday',
  domingo: 'Sunday',
};

const MONTH_MAP: Record<string, string> = {
  januar: 'January',
  janvier: 'January',
  januari: 'January',
  enero: 'January',
  februar: 'February',
  fevrier: 'February',
  februari: 'February',
  febrero: 'February',
  marz: 'March',
  maerz: 'March',
  mars: 'March',
  maart: 'March',
  marzo: 'March',
  april: 'April',
  avril: 'April',
  abril: 'April',
  mai: 'May',
  mei: 'May',
  mayo: 'May',
  juni: 'June',
  juin: 'June',
  junio: 'June',
  juli: 'July',
  juillet: 'July',
  julio: 'July',
  august: 'August',
  aout: 'August',
  augustus: 'August',
  agosto: 'August',
  september: 'September',
  septembre: 'September',
  septiembre: 'September',
  oktober: 'October',
  octobre: 'October',
  octubre: 'October',
  november: 'November',
  novembre: 'November',
  noviembre: 'November',
  dezember: 'December',
  decembre: 'December',
  december: 'December',
  diciembre: 'December',
};

function translateForeignDateFragment(input: string): string {
  let out = input.trim();

  // Translate weekday names
  out = out.replace(/\b[A-Za-zÀ-ÿ]+\b/g, (word) => {
    const folded = foldDiacritics(word.toLowerCase());
    if (WEEKDAY_MAP[folded]) return WEEKDAY_MAP[folded];
    if (MONTH_MAP[folded]) return MONTH_MAP[folded];
    return word;
  });

  // Remove comma after weekday and German ordinal dot before English month
  // ("Tuesday, 22. December 2026" -> "Tuesday 22 December 2026")
  out = out.replace(
    /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+/gi,
    '$1 '
  );
  out = out.replace(
    /\b(\d{1,2})\.\s+(January|February|March|April|May|June|July|August|September|October|November|December)\b/gi,
    '$1 $2'
  );

  // Clean trailing "Uhr" after time ("14:30 Uhr" -> "14:30")
  out = out.replace(/\b(\d{1,2}:\d{2})\s*uhr\b/gi, '$1');

  return out.replace(/\s+/g, ' ').trim();
}

function translateFacilityToken(raw: string): string {
  const cleaned = raw.trim().replace(/[.!?]+$/, '');
  if (!cleaned) return '';

  const replacements: Array<[RegExp, string]> = [
    [/\b(?:das|den|dem|der)\s+/gi, ''],
    [/\bpaketzustellzentrum\b/gi, 'parcel delivery center'],
    [/\bpaketsortierzentrum\b/gi, 'parcel sorting center'],
    [/\bpaketzentrum\b/gi, 'parcel sorting center'],
    [/\bzustellzentrum\b/gi, 'delivery center'],
    [/\bzieldepot\b/gi, 'destination depot'],
    [/\bverteilzentrum\b/gi, 'distribution center'],
    [/\blogistikzentrum\b/gi, 'logistics center'],
    [/\bpickup\s+paketshop\b/gi, 'Pickup ParcelShop'],
    [/\bpaketshop\b/gi, 'ParcelShop'],
    [/\bdepot\b/gi, 'depot'],
    [/\babsender\b/gi, 'sender'],
    [/\bempf[aä]nger\b/gi, 'recipient'],
    [/\bzollamt\b/gi, 'customs'],
    [/\bzoll\b/gi, 'customs'],
  ];

  let out = cleaned;
  for (const [re, rep] of replacements) {
    out = out.replace(re, rep);
  }
  return out.replace(/\s+/g, ' ').trim();
}

interface PatternRule {
  pattern: RegExp;
  replace: (match: RegExpMatchArray) => string;
}

const PATTERN_RULES: PatternRule[] = [
  {
    // "Ihr Paket wird voraussichtlich zugestellt am: Dienstag, 22. Dezember 2026"
    pattern:
      /^(?:ihr\s+paket\s+wird\s+)?voraussichtlich(?:e)?\s+(?:zugestellt|zustellung)(?:\s+am)?\s*[:\-]?\s*(.+?)\.?$/i,
    replace: (m) => `Estimated delivery: ${translateForeignDateFragment(m[1])}`,
  },
  {
    // "Zustellung voraussichtlich am: Dienstag, 22. Dezember 2026"
    pattern:
      /^zustellung\s+(?:erfolgt\s+)?voraussichtlich(?:\s+am)?\s*[:\-]?\s*(.+?)\.?$/i,
    replace: (m) => `Estimated delivery: ${translateForeignDateFragment(m[1])}`,
  },
  {
    // "Zustellung zwischen 10:00 und 13:00 Uhr"
    pattern:
      /^(?:die\s+)?zustellung\s+(?:erfolgt\s+)?(?:heute\s+)?zwischen\s+(.+?)\s+und\s+(.+?)(?:\s+uhr)?\.?$/i,
    replace: (m) =>
      `Delivery scheduled between ${translateForeignDateFragment(m[1])} and ${translateForeignDateFragment(m[2])}.`,
  },
  {
    // "Ihr Paket ist unterwegs ins Paketzustellzentrum." / "Unterwegs nach Erftstadt"
    pattern:
      /^(?:(ihr\s+paket|sendung)\s+ist\s+)?unterwegs\s+(?:ins|in\s+das|in\s+die|nach|zu|zum|zur|an)\s+(.+?)\.?$/i,
    replace: (m) => {
      const target = translateFacilityToken(m[2]);
      return m[1]
        ? `Your package is in transit to ${target}.`
        : `In transit to ${target}.`;
    },
  },
  {
    // "Ihr Paket ist im Paketzustellzentrum eingegangen." / "Im Paketzustellzentrum Duisburg eingegangen."
    pattern:
      /^(?:ihr\s+paket\s+ist\s+|sendung\s+ist\s+|ankunft\s+)?(?:im|in\s+der)\s+(paketzustellzentrum|paketsortierzentrum|paketzentrum|zustellzentrum|zieldepot|depot)(?:\s+(.+?))?\s+(?:eingegangen|eingetroffen|angekommen)\.?$/i,
    replace: (m) => {
      const facility = translateFacilityToken(m[1]);
      const loc = (m[2] || '').trim();
      return loc
        ? `Arrived at ${facility} (${loc}).`
        : `Arrived at ${facility}.`;
    },
  },
  {
    // "Im Paketzustellzentrum Erftstadt"
    pattern: /^im\s+(paketzustellzentrum|paketsortierzentrum|paketzentrum|zustellzentrum|zieldepot|depot)\s+(.+?)\.?$/i,
    replace: (m) => `At ${translateFacilityToken(m[1])} (${m[2].trim()}).`,
  },
  {
    // "Ihr Paket hat das Paketzentrum Duisburg verlassen."
    pattern:
      /^(?:ihr\s+paket\s+)?hat\s+(?:das\s+)?(paketzustellzentrum|paketsortierzentrum|paketzentrum|zustellzentrum|zieldepot|depot)(?:\s+(.+?))?\s+verlassen\.?$/i,
    replace: (m) => {
      const facility = translateFacilityToken(m[1]);
      const loc = (m[2] || '').trim();
      return loc
        ? `Departed from ${facility} (${loc}).`
        : `Departed from ${facility}.`;
    },
  },
  {
    // "Paket übergeben an DPD" / "Paket an DPD übergeben"
    pattern: /^(?:(?:ihr\s+)?paket|sendung)?\s*(?:wurde\s+)?(?:ubergeben|übergeben)\s+an\s+(.+?)\.?$/i,
    replace: (m) => `Handed over to ${translateFacilityToken(m[1])}.`,
  },
  {
    pattern: /^(?:(?:ihr\s+)?paket|sendung)?\s*(?:wurde\s+)?an\s+(.+?)\s+(?:ubergeben|übergeben)\.?$/i,
    replace: (m) => `Handed over to ${translateFacilityToken(m[1])}.`,
  },
  {
    // "Zugestellt an ..." / "Zugestellt am ..."
    pattern: /^(?:ihr\s+paket\s+(?:wurde\s+)?)?zugestellt\s+an\s*[:\-]?\s*(.+?)\.?$/i,
    replace: (m) => `Delivered to ${translateFacilityToken(m[1])}.`,
  },
  {
    pattern: /^(?:ihr\s+paket\s+(?:wurde\s+)?)?zugestellt\s+am\s*[:\-]?\s*(.+?)\.?$/i,
    replace: (m) => `Delivered on ${translateForeignDateFragment(m[1])}.`,
  },
  {
    pattern:
      /^(?:abgegeben\s+beim?\s+nachbarn|beim?\s+nachbarn\s+abgegeben)(?:\s*[:\-]\s*(.+?))?\.?$/i,
    replace: (m) =>
      m[1]?.trim() ? `Delivered to neighbor (${m[1].trim()}).` : 'Delivered to neighbor.',
  },
  {
    pattern: /^auf\s+dem\s+weg\s+(?:zum|zur|ins|in\s+das)\s+(.+?)\.?$/i,
    replace: (m) => `On the way to ${translateFacilityToken(m[1])}.`,
  },
  {
    pattern: /^im\s+(?:pickup\s+)?paketshop\s+(.+?)\s+(?:zur\s+abholung\s+bereit|abholbereit)\.?$/i,
    replace: (m) => `Available for pickup at ParcelShop ${m[1].trim()}.`,
  },
  {
    pattern: /^im\s+(?:pickup\s+)?paketshop\s+(.+?)\s+(?:abgegeben|zugestellt)\.?$/i,
    replace: (m) => `Delivered to ParcelShop ${m[1].trim()}.`,
  },
  {
    pattern:
      /^(?:ihr\s+paket\s+)?(?:wurde\s+)?an\s+einem\s+sicheren\s+ort(?:\s+(.+?))?\s+(?:abgelegt|abgestellt)\.?$/i,
    replace: (m) => {
      const extra = (m[1] || '').trim();
      return extra
        ? `Delivered to a safe place (${translateCompositionalTokens(extra)}).`
        : 'Delivered to a safe place.';
    },
  },
  {
    pattern: /^verz[oö]gerung(?:\s+(?:wegen|aufgrund|durch))?\s*[:\-]?\s*(.+?)\.?$/i,
    replace: (m) => `Transit delay: ${translateCompositionalTokens(m[1])}.`,
  },
];

// Multi-word clauses ordered longest-first for unseen European DPD/carrier text fallback
const CLAUSE_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bihr\s+paket\s+wird\s+voraussichtlich\s+zugestellt\b/gi, 'Estimated delivery'],
  [/\bihr\s+paket\s+konnte\s+(?:leider\s+)?nicht\s+zugestellt\s+werden\b/gi, 'Delivery attempt unsuccessful'],
  [/\bkonnte\s+(?:leider\s+)?nicht\s+zugestellt\s+werden\b/gi, 'delivery attempt unsuccessful'],
  [/\bwird\s+an\s+den\s+absender\s+zur[uü]ckgesandt\b/gi, 'is being returned to sender'],
  [/\ban\s+den\s+absender\s+zur[uü]ckgesandt\b/gi, 'returned to sender'],
  [/\bihr\s+paket\s+befindet\s+sich\b/gi, 'Your package is'],
  [/\bihr\s+paket\s+ist\b/gi, 'Your package is'],
  [/\bihr\s+paket\s+wurde\b/gi, 'Your package was'],
  [/\bihr\s+paket\s+wird\b/gi, 'Your package will be'],
  [/\bihre\s+sendung\s+ist\b/gi, 'Your shipment is'],
  [/\bihre\s+sendung\s+wurde\b/gi, 'Your shipment was'],
  [/\bwir\s+haben\b/gi, 'We have'],
  [/\bauf\s+dem\s+transportweg\b/gi, 'in transit'],
  [/\bin\s+der\s+zustellung\b/gi, 'out for delivery'],
  [/\bzur\s+abholung\s+bereit\b/gi, 'ready for pickup'],
  [/\bam\s+n[aä]chsten\s+werktag\b/gi, 'on the next business day'],
  [/\ban\s+einem\s+sicheren\s+ort\b/gi, 'at a safe place'],
  [/\bim\s+paketzustellzentrum\b/gi, 'at parcel delivery center'],
  [/\bins\s+paketzustellzentrum\b/gi, 'to parcel delivery center'],
  [/\bzum\s+paketzustellzentrum\b/gi, 'to parcel delivery center'],
  [/\bim\s+paketsortierzentrum\b/gi, 'at parcel sorting center'],
  [/\bins\s+paketsortierzentrum\b/gi, 'to parcel sorting center'],
  [/\bim\s+paketzentrum\b/gi, 'at parcel sorting center'],
  [/\bins\s+paketzentrum\b/gi, 'to parcel sorting center'],
  [/\bzum\s+paketzentrum\b/gi, 'to parcel sorting center'],
  [/\bim\s+zustellzentrum\b/gi, 'at delivery center'],
  [/\bim\s+zieldepot\b/gi, 'at destination depot'],
  [/\bim\s+pickup\s+paketshop\b/gi, 'at Pickup ParcelShop'],
  [/\bim\s+paketshop\b/gi, 'at ParcelShop'],
  [/\bauf\s+das\s+zustellfahrzeug\b/gi, 'onto delivery vehicle'],
  [/\bin\s+das\s+zustellfahrzeug\b/gi, 'into delivery vehicle'],
  [/\bf[uü]r\s+den\s+weitertransport\b/gi, 'for onward transit'],
  [/\berfolgreich\s+zugestellt\b/gi, 'delivered'],
  [/\bwird\s+heute\s+zugestellt\b/gi, 'is out for delivery today'],
  [/\bwordt\s+vandaag\s+bezorgd\b/gi, 'is out for delivery today'],
  [/\ben\s+cours\s+d['’]acheminement\b/gi, 'in transit'],
  [/\ben\s+cours\s+de\s+livraison\b/gi, 'out for delivery'],
  [/\bpris\s+en\s+charge\b/gi, 'picked up'],
  [/\bpoint\s+relais\b/gi, 'pickup point'],
  [/\bgem[aä](?:ß|ss)\s+abstellerlaubnis\b/gi, 'per drop-off authorization'],
  [/\bgem[aä](?:ß|ss)\s+abstellgenehmigung\b/gi, 'per drop-off authorization'],
  [/\baufgrund\s+einer\s+betriebsst[oö]rung\b/gi, 'due to an operational disruption'],
  [/\bverz[oö]gert\s+sich\s+die\s+zustellung\b/gi, 'delivery is delayed'],
];

const WORD_GLOSSARY: Record<string, string> = {
  // German nouns & adjectives
  paket: 'parcel',
  pakets: 'parcel',
  sendung: 'shipment',
  paketzustellzentrum: 'parcel delivery center',
  paketsortierzentrum: 'parcel sorting center',
  paketzentrum: 'parcel sorting center',
  zustellzentrum: 'delivery center',
  zieldepot: 'destination depot',
  verteilzentrum: 'distribution center',
  paketshop: 'ParcelShop',
  zustellfahrzeug: 'delivery vehicle',
  zustellung: 'delivery',
  zustellversuch: 'delivery attempt',
  zustelltermin: 'delivery date',
  empfanger: 'recipient',
  absender: 'sender',
  nachbar: 'neighbor',
  nachbarn: 'neighbor',
  adresse: 'address',
  wunschort: 'requested safe place',
  abstellerlaubnis: 'drop-off authorization',
  abstellgenehmigung: 'drop-off authorization',
  abholung: 'pickup',
  zoll: 'customs',
  zollamt: 'customs',
  zollabfertigung: 'customs clearance',
  verzollung: 'customs clearance',
  zollfreigabe: 'customs release',
  rucksendung: 'return to sender',
  weitertransport: 'onward transit',
  weiterleitung: 'forwarding',
  umleitung: 'redirection',
  verzogerung: 'delay',
  betriebsstorung: 'operational disruption',
  unwetter: 'weather conditions',
  auslastung: 'parcel volume',
  daten: 'data',
  auftragsdaten: 'order data',
  sendungsdaten: 'shipment data',
  werktag: 'business day',
  heute: 'today',
  morgen: 'tomorrow',
  aktuell: 'currently',
  leider: 'unfortunately',
  voraussichtlich: 'estimated',
  intern: 'internally',
  ort: 'location',
  sicheren: 'safe',
  gemass: 'per',

  // German verbs / participles
  unterwegs: 'in transit',
  eingegangen: 'arrived',
  eingetroffen: 'arrived',
  angekommen: 'arrived',
  verlassen: 'departed',
  ubergeben: 'handed over',
  abgeholt: 'picked up',
  abholbereit: 'ready for pickup',
  abgegeben: 'dropped off',
  abgestellt: 'left',
  abgelegt: 'left',
  sortiert: 'sorted',
  umgeladen: 'transferred',
  geladen: 'loaded',
  vorbereitet: 'prepared',
  weitergeleitet: 'forwarded',
  umgeleitet: 'redirected',
  verschoben: 'rescheduled',
  geandert: 'changed',
  benachrichtigt: 'notified',
  verweigert: 'refused',
  unbekannt: 'unknown',
  verzogen: 'moved',
  fehlerhaft: 'incorrect',
  unvollstandig: 'incomplete',
  beschadigt: 'damaged',
  zuruckgesandt: 'returned',
  verzogert: 'delayed',
  erhalten: 'received',
  erfolgt: 'scheduled',
  wartet: 'waiting',
  liegt: 'is held',
  befindet: 'is',
  tauschen: 'exchange',
  aus: '',

  // German function words
  ihr: 'your',
  ihre: 'your',
  ihres: 'your',
  wir: 'we',
  ist: 'is',
  sind: 'are',
  wird: 'will be',
  wurde: 'was',
  wurden: 'were',
  hat: 'has',
  haben: 'have',
  kann: 'can',
  konnte: 'could',
  werden: 'be',
  sich: '',
  nicht: 'not',
  im: 'at',
  ins: 'to',
  in: 'in',
  am: 'on',
  um: 'at',
  an: 'to',
  auf: 'on',
  bei: 'at',
  beim: 'at',
  nach: 'to',
  zu: 'to',
  zum: 'to',
  zur: 'to',
  vom: 'from',
  von: 'from',
  ausser: 'except',
  durch: 'by',
  wegen: 'due to',
  aufgrund: 'due to',
  fur: 'for',
  mit: 'with',
  ohne: 'without',
  zwischen: 'between',
  und: 'and',
  oder: 'or',
  der: 'the',
  die: 'the',
  das: 'the',
  den: 'the',
  dem: 'the',
  des: 'of',
  ein: 'a',
  eine: 'a',
  einem: 'a',
  einer: 'a',
  eines: 'a',

  // French / Dutch / Spanish / Italian / Polish common carrier words
  le: 'the',
  la: 'the',
  les: 'the',
  est: 'is',
  par: 'by',
  votre: 'your',
  colis: 'parcel',
  livraison: 'delivery',
  livre: 'delivered',
  acheminement: 'transit',
  destinataire: 'recipient',
  expediteur: 'sender',
  uw: 'your',
  wordt: 'is',
  vandaag: 'today',
  pakket: 'parcel',
  zending: 'shipment',
  bezorgd: 'delivered',
  bezorging: 'delivery',
  onderweg: 'in transit',
  aangemeld: 'pre-advised',
  afgeleverd: 'delivered',
  opgehaald: 'picked up',
  afhaalpunt: 'pickup point',
  przesylka: 'parcel',
  doreczenie: 'delivery',
  doreczono: 'delivered',
  kurier: 'courier',
  paquete: 'parcel',
  reparto: 'delivery',
  entregado: 'delivered',
  consegna: 'delivery',
  consegnato: 'delivered',
};

const NON_ENGLISH_SIGNAL_RE =
  /\b(?:paket|pakets|paketzustellzentrum|paketsortierzentrum|paketzentrum|zustellzentrum|zieldepot|verteilzentrum|paketshop|sendung|zustellung|zustellversuch|zustelltermin|zustellfahrzeug|zugestellt|eingegangen|eingetroffen|unterwegs|übergeben|ubergeben|abgeholt|abholbereit|abgestellt|abgegeben|abgelegt|abstellerlaubnis|abstellgenehmigung|wunschort|nachbar|nachbarn|empfänger|empfanger|absender|voraussichtlich|rücksendung|rucksendung|zurückgesandt|zuruckgesandt|zollabfertigung|verzollung|zollfreigabe|verzögerung|verzogerung|auftragsdaten|sendungsdaten|weitertransport|umgeladen|umgeleitet|verweigert|betriebsstörung|betriebsstorung|colis|livraison|livré|acheminement|destinataire|expéditeur|pakket|zending|bezorgd|bezorging|onderweg|aangemeld|afgeleverd|afhaalpunt|przesyłka|przesylka|doręczenie|doreczenie|doręczono|doreczono|paquete|entregado|consegna|consegnato)\b/i;

const FOREIGN_GRAMMAR_PAIR_RE =
  /\b(?:ihr|ihre|wird|wurde|zur|zum|ins|beim|vom|nicht|heute|morgen|wegen|aufgrund|voraussichtlich|zwischen|erfolgreich|votre|aujourd'hui|vandaag|wordt)\b/gi;

function looksNonEnglishCarrierText(text: string): boolean {
  if (NON_ENGLISH_SIGNAL_RE.test(text)) return true;
  const grammarMatches = text.match(FOREIGN_GRAMMAR_PAIR_RE);
  return Boolean(grammarMatches && grammarMatches.length >= 2);
}

function translateCompositionalTokens(text: string): string {
  let out = translateForeignDateFragment(text);

  for (const [pattern, replacement] of CLAUSE_REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }

  out = out.replace(/\b[A-Za-zÀ-ÿ]+\b/g, (word) => {
    const folded = foldDiacritics(word.toLowerCase());
    if (WORD_GLOSSARY[folded] !== undefined) {
      return WORD_GLOSSARY[folded];
    }
    // Generic German compound suffixes
    if (folded.endsWith('zustellzentrum') && folded.length > 14) {
      return 'parcel delivery center';
    }
    if (folded.endsWith('paketzentrum') && folded.length > 12) {
      return 'parcel sorting center';
    }
    if (folded.endsWith('zentrum') && folded.length > 7) {
      return `${folded.slice(0, -7)} center`;
    }
    if (folded.endsWith('depot') && folded.length > 5) {
      return `${folded.slice(0, -5)} depot`;
    }
    return word;
  });

  // Tidy duplicated prepositions/articles & spacing
  out = out
    .replace(/\b(to|at|in|on|the|for|from)\s+\1\b/gi, '$1')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!out) return text;
  return out.charAt(0).toUpperCase() + out.slice(1);
}

/**
 * Translates known and unseen non-English courier checkpoint phrases into clear English
 * with zero external API calls. Already-English text is returned unchanged.
 */
export function translateCarrierCheckpointText(text: string | null | undefined): string {
  if (!text) return '';
  const trimmed = String(text).trim();
  if (!trimmed) return '';

  const lookup = normalizeLookupKey(trimmed);
  const foldedLookup = foldDiacritics(lookup);
  const digraphLookup = foldGermanDigraphs(lookup);

  const exact =
    EXACT_PHRASE_MAP[lookup] ||
    EXACT_PHRASE_MAP[foldedLookup] ||
    EXACT_PHRASE_MAP[digraphLookup];
  if (exact) {
    return exact;
  }

  for (const rule of PATTERN_RULES) {
    const match = trimmed.match(rule.pattern);
    if (match) {
      return rule.replace(match);
    }
  }

  if (looksNonEnglishCarrierText(trimmed)) {
    return translateCompositionalTokens(trimmed);
  }

  return trimmed;
}
