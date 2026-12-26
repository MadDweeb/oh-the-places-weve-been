// Visited places, saved on the device.
// Shape:
// {
//   version: 1,
//   countries: { [code]: { addedAt } },
//   cities:    { [key]:  { name, country, lat, lon, addedAt } },
//   visits:    { [placeKey]: [{ id, start, end, note, photos: [photoId], with: [name], cities?: [city key] }] },
//   home:      { type: 'city' | 'country', name, country, lat, lon } | undefined
// }
// placeKey is "country:JP" or "city:<city key>". A visit to one city is saved under
// that city; a visit to several is saved once, under the country, with their keys in
// "cities" (in the order they were picked). Photo files live in IndexedDB (photos.js).

const KEY = 'otpib.data';
const listeners = new Set();

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const data = JSON.parse(raw);
      if (data && typeof data.countries === 'object') {
        data.cities = data.cities || {};
        data.visits = data.visits || {};
        return data;
      }
    }
  } catch (e) { /* storage blocked or corrupt: start empty */ }
  return { version: 1, countries: {}, cities: {}, visits: {} };
}

let data = read();

function write() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* ignore */ }
  listeners.forEach(fn => fn(data));
}

const now = () => new Date().toISOString();

/** Mark a country visited, keeping its first "added" date. */
function markCountry(code) {
  data.countries[code] = data.countries[code] || { addedAt: now() };
}

/** Save a city (and its country), keeping it as it was if it's already there. Returns its key. */
function putCity(city) {
  const key = cityKey(city);
  data.cities[key] = data.cities[key] || { name: city.name, country: city.country, lat: city.lat, lon: city.lon, addedAt: now() };
  markCountry(city.country);
  return key;
}

/** Take a visit out of a place. */
function dropVisit(place, id) {
  const left = (data.visits[place] || []).filter(v => v.id !== id);
  if (left.length) data.visits[place] = left; else delete data.visits[place];
}

/** Save a visit where its cities say it belongs, replacing the copy saved under `from` (if any). */
function putVisit(from, country, cities, visit) {
  if (from) dropVisit(from, visit.id);
  const place = cities.length === 1 ? cityPlace(cities[0]) : countryPlace(country);
  const clean = { id: visit.id, start: visit.start || '', end: visit.end || '', note: visit.note || '', photos: visit.photos || [], with: visit.with || [] };
  if (cities.length > 1) clean.cities = [...cities];
  (data.visits[place] || (data.visits[place] = [])).push(clean);
}

/** Stable key for a city, so the same place found two ways isn't added twice. */
export function cityKey(city) {
  const name = city.name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  return `${city.country}:${name}:${Math.round(city.lat * 5) / 5},${Math.round(city.lon * 5) / 5}`;
}

export const countryPlace = code => `country:${code}`;
export const cityPlace = key => `city:${key}`;

/** The city keys a saved visit covers (none for a visit to the country as a whole). */
const visitCities = (place, v) => (place.startsWith('city:') ? [place.slice(5)] : v.cities || []).filter(k => data.cities[k]);

/** The places a saved visit counts for: its cities, or the country as a whole. */
function visitPlaces(place, v) {
  const keys = visitCities(place, v);
  return keys.length ? keys.map(cityPlace) : [place];
}

/** A visit as the screens use it: with where it's saved and the cities it covers. */
function describeVisit(place, v) {
  const cities = visitCities(place, v);
  return { ...v, place, cities, cityNames: cities.map(k => data.cities[k].name) };
}

const byDate = (a, b) => (b.start || '').localeCompare(a.start || '') || b.id.localeCompare(a.id);

export const store = {
  get data() { return data; },

  isVisited(code) { return Boolean(data.countries[code]); },
  visitedCodes() { return Object.keys(data.countries); },

  setVisited(code, visited) {
    if (visited) {
      markCountry(code);
    } else {
      delete data.countries[code];
      delete data.visits[countryPlace(code)];
      // A country you haven't been to can't have cities you've been to.
      for (const [k, c] of Object.entries(data.cities)) {
        if (c.country === code) { delete data.cities[k]; delete data.visits[cityPlace(k)]; }
      }
    }
    write();
  },

  hasCity(city) { return Boolean(data.cities[cityKey(city)]); },
  cities() { return Object.entries(data.cities).map(([key, c]) => ({ key, ...c })); },
  citiesIn(code) { return this.cities().filter(c => c.country === code).sort((a, b) => a.name.localeCompare(b.name)); },

  addCity(city) {
    const key = putCity(city);
    write();
    return key;
  },

  /** Remove a city and its visits. A visit that also covers other cities stays, without this one. */
  removeCity(key) {
    const country = data.cities[key]?.country;
    delete data.cities[key];
    delete data.visits[cityPlace(key)];
    for (const v of (data.visits[countryPlace(country)] || []).slice()) {
      if (v.cities?.includes(key)) putVisit(countryPlace(country), country, v.cities.filter(k => k !== key), v);
    }
    write();
  },

  /* ----- Visits (dates, notes, photos) ----- */

  /** One saved visit, or null. */
  visit(place, id) {
    const v = (data.visits[place] || []).find(x => x.id === id);
    return v ? describeVisit(place, v) : null;
  },

  /** All visits in a country, including its cities' visits, newest first. */
  visitsInCountry(code) {
    const places = [countryPlace(code), ...this.citiesIn(code).map(c => cityPlace(c.key))];
    return places.flatMap(p => (data.visits[p] || []).map(v => describeVisit(p, v))).sort(byDate);
  },

  /** All visits that include a city, newest first. */
  visitsInCity(key) {
    const c = data.cities[key];
    return c ? this.visitsInCountry(c.country).filter(v => v.cities.includes(key)) : [];
  },

  /**
   * Save a visit to a country, or to one or more of its cities (by key).
   * from: where it was saved before, if it's not new. newCities: cities to add along with it.
   */
  saveVisit(visit, { country, cities = [], from = null, newCities = [] }) {
    newCities.forEach(putCity);
    markCountry(country);
    putVisit(from, country, cities, visit);
    write();
  },

  deleteVisit(place, id) {
    dropVisit(place, id);
    write();
  },

  /* ----- Home ----- */

  get home() { return data.home || null; },

  /** Set (or clear, with null) your home. Your home country counts as visited. */
  setHome(home) {
    if (home) {
      data.home = { type: home.type, name: home.name, country: home.country, lat: home.lat, lon: home.lon };
      markCountry(home.country);
    } else {
      delete data.home;
    }
    write();
  },

  /* ----- Travel partners ----- */

  /** Everyone you've tagged on a visit, with how many places you've been to together. */
  people() {
    const places = new Map(); // name -> Set of place keys
    for (const [place, visits] of Object.entries(data.visits)) {
      for (const v of visits) for (const name of v.with || []) {
        if (!places.has(name)) places.set(name, new Set());
        visitPlaces(place, v).forEach(p => places.get(name).add(p));
      }
    }
    return [...places].map(([name, set]) => ({ name, places: set.size }))
      .sort((a, b) => b.places - a.places || a.name.localeCompare(b.name));
  },

  /** Country codes and city keys you've visited with this person. A city counts for its country too. */
  placesWith(name) {
    const countries = new Set(), cities = new Set();
    for (const [place, visits] of Object.entries(data.visits)) {
      for (const v of visits) {
        if (!(v.with || []).includes(name)) continue;
        if (place.startsWith('country:')) countries.add(place.slice(8));
        for (const key of visitCities(place, v)) { cities.add(key); countries.add(data.cities[key].country); }
      }
    }
    return { countries, cities };
  },

  renamePerson(from, to) {
    for (const visits of Object.values(data.visits)) for (const v of visits) {
      if (!v.with || !v.with.includes(from)) continue;
      v.with = [...new Set(v.with.map(n => (n === from ? to : n)))];
    }
    write();
  },

  usedPhotoIds() {
    return Object.values(data.visits).flat().flatMap(v => v.photos || []);
  },

  /** Replace everything (used by restore from backup). */
  replaceAll(newData) {
    data = { version: 1, ...newData, countries: newData.countries || {}, cities: newData.cities || {}, visits: newData.visits || {} };
    write();
  },

  /** Add many places in one save. Each item is {type:'country', code} or {type:'city', ...city}. */
  addMany(items) {
    for (const it of items) {
      if (it.type === 'country') markCountry(it.code);
      else putCity(it);
    }
    write();
  },

  /** Put back an earlier snapshot (used by Undo). */
  restore(snapshot) {
    data = JSON.parse(snapshot);
    data.visits = data.visits || {};
    write();
  },
  snapshot() { return JSON.stringify(data); },

  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
};

// Ask the browser not to evict our data when space runs low.
if (navigator.storage && navigator.storage.persist) {
  navigator.storage.persist().catch(() => {});
}
