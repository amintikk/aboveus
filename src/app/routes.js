// Flight routes (origin and destination) from adsbdb.com, through our cached proxy /api/route/<callsign>.
// Route databases map a callsign to its usual route, which is sometimes stale or wrong for a given day,
// so every route is checked against the aircraft's real position and heading before it is shown.
const D2R = Math.PI / 180, R = 6371; // km

const cache = new Map(); // callsign -> Promise<route|null>

// Common English city names returned by the database, in Spanish.
const CITY_ES = {
  London: 'Londres', Lisbon: 'Lisboa', Paris: 'París', Rome: 'Roma', Milan: 'Milán', Venice: 'Venecia', Naples: 'Nápoles',
  Turin: 'Turín', Florence: 'Florencia', Brussels: 'Bruselas', Geneva: 'Ginebra', Zurich: 'Zúrich', Munich: 'Múnich',
  Cologne: 'Colonia', Frankfurt: 'Fráncfort', 'Frankfurt am Main': 'Fráncfort', Nuremberg: 'Núremberg', Hamburg: 'Hamburgo',
  Vienna: 'Viena', Prague: 'Praga', Warsaw: 'Varsovia', Copenhagen: 'Copenhague', Stockholm: 'Estocolmo', Athens: 'Atenas',
  Moscow: 'Moscú', Istanbul: 'Estambul', Cairo: 'El Cairo', Marrakesh: 'Marrakech', Algiers: 'Argel', Tangier: 'Tánger',
  'New York': 'Nueva York', Philadelphia: 'Filadelfia', 'Mexico City': 'Ciudad de México', 'Sao Paulo': 'São Paulo',
  Dublin: 'Dublín', Edinburgh: 'Edimburgo', Luxembourg: 'Luxemburgo', Bucharest: 'Bucarest', Basel: 'Basilea',
  Seville: 'Sevilla', Saragossa: 'Zaragoza', Corunna: 'A Coruña', 'A Coruna': 'A Coruña', Majorca: 'Mallorca',
  'Palma De Mallorca': 'Palma', 'Palma de Mallorca': 'Palma', Tenerife: 'Tenerife', Antwerp: 'Amberes', Hanover: 'Hannover',
  Bogota: 'Bogotá', Medellin: 'Medellín', 'Panama City': 'Ciudad de Panamá', Asuncion: 'Asunción', Cancun: 'Cancún', Havana: 'La Habana',
  'Santo Domingo': 'Santo Domingo', 'San Jose': 'San José', 'Rio De Janeiro': 'Río de Janeiro', 'Rio de Janeiro': 'Río de Janeiro', Montreal: 'Montreal',
  Marrakech: 'Marrakech', Tunis: 'Túnez', Casablanca: 'Casablanca', Amsterdam: 'Ámsterdam', Berlin: 'Berlín', Dusseldorf: 'Düsseldorf',
  Beijing: 'Pekín', Tokyo: 'Tokio', Singapore: 'Singapur', 'Cape Town': 'Ciudad del Cabo', Dubai: 'Dubái', Doha: 'Doha',
};
const city = ap => CITY_ES[ap.municipality] || ap.municipality || ap.name;

const ready = new Map(); // callsign -> route|null, once the answer is in

export function getRoute(callsign) {
  const cs = (callsign || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{3,8}$/.test(cs)) return Promise.resolve(null);
  if (!cache.has(cs)) {
    const p = fetch(`/api/route/${cs}`).then(r => {
      if (r.status === 404) return null; // no route known: a final answer
      if (!r.ok) throw new Error(`route ${r.status}`); // rate limit or upstream error: retry later
      return r.json();
    }).then(j => {
      const fr = j?.response?.flightroute;
      if (!fr?.origin || !fr?.destination) return null;
      const ap = a => ({ city: city(a), iata: a.iata_code || a.icao_code, name: a.name, lat: a.latitude, lon: a.longitude });
      return { airline: fr.airline?.name || null, origin: ap(fr.origin), destination: ap(fr.destination) };
    }).then(rt => { ready.set(cs, rt); return rt; }, () => {
      // transient failure: no route for now, and forget it after a minute so a later look can ask again
      ready.set(cs, null);
      setTimeout(() => { if (cache.get(cs) === p) { cache.delete(cs); ready.delete(cs); } }, 60000);
      return null;
    });
    cache.set(cs, p);
  }
  return cache.get(cs);
}

// Synchronous peek for the draw loop: the route (or null) if the answer already arrived, else undefined.
export function routeIfReady(callsign) {
  const cs = (callsign || '').trim().toUpperCase();
  if (ready.has(cs)) return ready.get(cs);
  if (!cache.has(cs)) getRoute(cs);
  return undefined;
}

function dist(lat1, lon1, lat2, lon2) {
  const a = Math.sin((lat2 - lat1) * D2R / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin((lon2 - lon1) * D2R / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin((lon2 - lon1) * D2R) * Math.cos(lat2 * D2R);
  const x = Math.cos(lat1 * D2R) * Math.sin(lat2 * D2R) - Math.sin(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.cos((lon2 - lon1) * D2R);
  return (Math.atan2(y, x) / D2R + 360) % 360;
}

// Checks the route against the aircraft (lat, lon, track). Returns null when it does not fit,
// otherwise distances along the great circle from origin to destination.
export function checkRoute(route, a) {
  if (!route || typeof a.lat !== 'number') return null;
  const o = route.origin, d = route.destination;
  if ([o.lat, o.lon, d.lat, d.lon].some(x => typeof x !== 'number')) return null;
  const total = dist(o.lat, o.lon, d.lat, d.lon);
  if (total < 20) return null;
  const d13 = dist(o.lat, o.lon, a.lat, a.lon) / R;
  const t13 = bearing(o.lat, o.lon, a.lat, a.lon) * D2R, t12 = bearing(o.lat, o.lon, d.lat, d.lon) * D2R;
  const xtd = Math.asin(Math.sin(d13) * Math.sin(t13 - t12)) * R; // cross-track, km
  const atd = Math.acos(Math.max(-1, Math.min(1, Math.cos(d13) / Math.cos(xtd / R)))) * R * Math.sign(Math.cos(t13 - t12));
  const remaining = dist(a.lat, a.lon, d.lat, d.lon);
  // Off the path, before the origin or past the destination: not this flight's route today.
  if (Math.abs(xtd) > Math.max(120, total * 0.15) || atd < -80 || atd > total + 80) return null;
  // Heading must point roughly to the destination (except on approach, where aircraft turn a lot).
  if (a.track != null && remaining > 150) {
    const want = bearing(a.lat, a.lon, d.lat, d.lon), diff = Math.abs(((a.track - want + 540) % 360) - 180);
    if (diff > 50) return null;
  }
  const flown = Math.max(0, Math.min(total, atd));
  return { total, flown, remaining, progress: flown / total };
}
