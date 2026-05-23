// ================================================
// SOS-CH — Script principal
// Projet WebGIS — HEIG-VD
// ================================================

// Adresse du serveur de calcul d'itinéraires (OSRM, gratuit et public)
const OSRM_BASE = "https://router.project-osrm.org";

// ── 1. SYSTÈME DE COORDONNÉES ──────────────────
// La Suisse utilise le système LV95 (EPSG:2056) au lieu du GPS classique (WGS84).
// On doit enregistrer cette projection pour qu'OpenLayers sache comment l'utiliser.

const limitesSuisse = [2420000, 1030000, 2900000, 1360000];

proj4.defs(
  "EPSG:2056",
  "+proj=somerc +lat_0=46.95240555555556 +lon_0=7.439583333333333 +k_0=1 " +
  "+x_0=2600000 +y_0=1200000 +ellps=bessel " +
  "+towgs84=674.374,15.056,405.346,0,0,0,0 +units=m +no_defs"
);
ol.proj.proj4.register(proj4);

const projectionSuisse = new ol.proj.Projection({
  code: "EPSG:2056",
  extent: limitesSuisse,
});

// ── 2. CRÉATION DE LA CARTE ────────────────────
// On crée la carte OpenLayers avec le fond de carte swisstopo.

const carte = new ol.Map({
  target: "map",
  layers: [
    new ol.layer.Tile({
      source: new ol.source.TileWMS({
        url: "https://wms.geo.admin.ch/",
        params: {
          LAYERS: "ch.swisstopo.pixelkarte-farbe",
          FORMAT: "image/png",
          VERSION: "1.3.0",
        },
        serverType: "mapserver",
        projection: projectionSuisse,
      }),
    }),
  ],
  view: new ol.View({
    projection: projectionSuisse,
    center: [2660000, 1190000], // centre de la Suisse en LV95
    zoom: 2,
    minZoom: 2,
    extent: [2485000, 1075000, 2834000, 1296000], // limites du déplacement
    constrainOnlyCenter: true,
  }),
});

// ── 3. STYLES DES POINTS D'INTÉRÊT ────────────
// Chaque service d'urgence a sa propre couleur.
// On définit aussi un style "sélectionné" (plus grand) quand on clique dessus.

const styleRouge  = creerStylePoint("red");
const styleBleu   = creerStylePoint("blue");
const styleVert   = creerStylePoint("green");

const stylesNormaux = {
  rouge: styleRouge,
  bleu:  styleBleu,
  vert:  styleVert,
};

const stylesSelectionnes = {
  rouge: creerStylePoint("red",   10),
  bleu:  creerStylePoint("blue",  10),
  vert:  creerStylePoint("green", 10),
};

// Fonction utilitaire pour créer un style de point circulaire
function creerStylePoint(couleur, rayon = 6) {
  return new ol.style.Style({
    image: new ol.style.Circle({
      radius: rayon,
      fill:   new ol.style.Fill({ color: couleur }),
      stroke: new ol.style.Stroke({ color: "white", width: 2 }),
    }),
  });
}

// Informations sur chaque type de service (pour l'affichage dans le panneau)
const infoServices = {
  rouge: { label: "Caserne de pompiers", couleurTexte: "#e02424" },
  bleu:  { label: "Poste de police",     couleurTexte: "#1a56db" },
  vert:  { label: "Hôpital",             couleurTexte: "#057a55" },
};

// ── 4. MARQUEUR DE CLIC (CROIX ORANGE) ────────
// Quand l'utilisateur clique sur la carte, on affiche une petite croix orange.

const svgCroix = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
  <circle cx="16" cy="16" r="13" fill="none" stroke="white" stroke-width="3"/>
  <circle cx="16" cy="16" r="13" fill="none" stroke="#ff6600" stroke-width="1.5"/>
  <line x1="16" y1="2"  x2="16" y2="10" stroke="white" stroke-width="3" stroke-linecap="round"/>
  <line x1="16" y1="2"  x2="16" y2="10" stroke="#ff6600" stroke-width="1.5" stroke-linecap="round"/>
  <line x1="16" y1="22" x2="16" y2="30" stroke="white" stroke-width="3" stroke-linecap="round"/>
  <line x1="16" y1="22" x2="16" y2="30" stroke="#ff6600" stroke-width="1.5" stroke-linecap="round"/>
  <line x1="2"  y1="16" x2="10" y2="16" stroke="white" stroke-width="3" stroke-linecap="round"/>
  <line x1="2"  y1="16" x2="10" y2="16" stroke="#ff6600" stroke-width="1.5" stroke-linecap="round"/>
  <line x1="22" y1="16" x2="30" y2="16" stroke="white" stroke-width="3" stroke-linecap="round"/>
  <line x1="22" y1="16" x2="30" y2="16" stroke="#ff6600" stroke-width="1.5" stroke-linecap="round"/>
  <circle cx="16" cy="16" r="2.5" fill="#ff6600" stroke="white" stroke-width="1.5"/>
</svg>`;

const sourceCroix = new ol.source.Vector();
const coucheCroix = new ol.layer.Vector({
  source: sourceCroix,
  zIndex: 700,
  style: new ol.style.Style({
    image: new ol.style.Icon({
      src: "data:image/svg+xml;utf8," + encodeURIComponent(svgCroix),
      anchor: [0.5, 0.5],
    }),
  }),
});
carte.addLayer(coucheCroix);

// ── 5. FONCTIONS DE CONVERSION DE COORDONNÉES ──
// OSRM utilise WGS84 (longitude/latitude classique)
// OpenLayers affiche la carte en LV95 (coordonnées suisses)
// → On doit convertir à chaque fois qu'on appelle OSRM

function lv95VersWgs84(coord) {
  return ol.proj.transform(coord, "EPSG:2056", "EPSG:4326");
}

function wgs84VersLv95(coord) {
  return ol.proj.transform(coord, "EPSG:4326", "EPSG:2056");
}

// ── 6. SOURCES DES POINTS D'INTÉRÊT ───────────
// On stocke les données chargées depuis les fichiers GeoJSON
// pour pouvoir calculer les distances plus tard.

const sourcesPOI = {}; // { rouge: ol.source.Vector, bleu: ..., vert: ... }

// Nombre de candidats à tester avec OSRM pour chaque service
// (on prend les 5 plus proches en distance directe, puis OSRM choisit le plus rapide)
const NB_CANDIDATS = 5;

// Retourne les N points les plus proches (en distance à vol d'oiseau)
function getCandidatsProches(coordLv95, couleur) {
  const source = sourcesPOI[couleur];
  if (!source) return [];

  return source.getFeatures()
    .filter(f => f.getGeometry())
    .map(f => {
      const c = f.getGeometry().getCoordinates();
      const distance = Math.hypot(c[0] - coordLv95[0], c[1] - coordLv95[1]);
      return { feature: f, distance };
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, NB_CANDIDATS)
    .map(x => x.feature);
}

// ── 7. CALCUL D'ITINÉRAIRE AVEC OSRM ──────────
// On appelle l'API OSRM pour obtenir le temps de trajet entre deux points.

async function calculerItineraire(depuisWgs84, versWgs84) {
  const url =
    `${OSRM_BASE}/route/v1/driving/` +
    `${depuisWgs84[0]},${depuisWgs84[1]};${versWgs84[0]},${versWgs84[1]}` +
    `?overview=full&geometries=geojson`;

  const reponse = await fetch(url);
  if (!reponse.ok) throw new Error("Erreur OSRM: " + reponse.status);

  const donnees = await reponse.json();
  if (donnees.code !== "Ok" || !donnees.routes?.length) {
    throw new Error("Aucun itinéraire trouvé");
  }

  const route = donnees.routes[0];
  return {
    duree:    route.duration,           // en secondes
    distance: route.distance / 1000,   // converti en km
    coords:   route.geometry.coordinates, // liste de points [lon, lat]
  };
}

// Trouve le POI le plus rapide à atteindre parmi les candidats
async function trouverPOILePlusRapide(depuisLv95, couleur) {
  const candidats = getCandidatsProches(depuisLv95, couleur);
  if (!candidats.length) return null;

  const depuisWgs84 = lv95VersWgs84(depuisLv95);

  // On lance toutes les requêtes OSRM en parallèle pour aller plus vite
  const resultats = await Promise.all(
    candidats.map(async (feature) => {
      try {
        const coordDest = lv95VersWgs84(feature.getGeometry().getCoordinates());
        const route = await calculerItineraire(depuisWgs84, coordDest);
        return { feature, route, duree: route.duree };
      } catch {
        return { feature, route: null, duree: Infinity };
      }
    })
  );

  // On retourne celui avec la durée minimale
  return resultats.reduce((meilleur, r) => r.duree < meilleur.duree ? r : meilleur, resultats[0]);
}

// ── 8. AFFICHAGE DES ITINÉRAIRES ──────────────
// Chaque service a son propre layer de ligne sur la carte.

const couchesItineraires = { rouge: null, bleu: null, vert: null };
const derniersResultats  = { rouge: null, bleu:  null, vert:  null };

const couleursLignes = {
  rouge: "#e02424",
  bleu:  "#1a56db",
  vert:  "#057a55",
};

function supprimerItineraire(couleur) {
  if (couchesItineraires[couleur]) {
    carte.removeLayer(couchesItineraires[couleur]);
    couchesItineraires[couleur] = null;
  }
}

function supprimerTousLesItineraires() {
  Object.keys(couchesItineraires).forEach(supprimerItineraire);
}

function afficherItineraire(coords, couleur) {
  supprimerItineraire(couleur);

  // Convertir les coordonnées WGS84 → LV95 pour les dessiner sur la carte
  const coordsLv95 = coords.map(([lon, lat]) => wgs84VersLv95([lon, lat]));

  const feature = new ol.Feature({
    geometry: new ol.geom.LineString(coordsLv95),
  });

  // Double trait: blanc en dessous pour la lisibilité, couleur par-dessus
  feature.setStyle([
    new ol.style.Style({ stroke: new ol.style.Stroke({ color: "white", width: 7 }) }),
    new ol.style.Style({ stroke: new ol.style.Stroke({ color: couleursLignes[couleur], width: 4, lineDash: [12, 6] }) }),
  ]);

  couchesItineraires[couleur] = new ol.layer.Vector({
    source: new ol.source.Vector({ features: [feature] }),
    zIndex: 500,
  });
  carte.addLayer(couchesItineraires[couleur]);
}

// ── 9. PANNEAU D'INFORMATION D'UN POI ─────────
// Quand on clique directement sur un point, on affiche ses détails.

const panneauPOI    = document.getElementById("panneau-poi");
const elPoiType     = document.getElementById("poi-type");
const elPoiNom      = document.getElementById("poi-nom");
const elPoiCorps    = document.getElementById("panneau-poi-corps");
const btnPoiFermer  = document.getElementById("poi-fermer");

let featureSelectionnee = null;
let couleurSelectionnee = null;

function fermerPanneauPOI() {
  panneauPOI.style.display = "none";
  if (featureSelectionnee) {
    featureSelectionnee.setStyle(stylesNormaux[couleurSelectionnee]);
    featureSelectionnee = null;
    couleurSelectionnee = null;
  }
}

btnPoiFermer.addEventListener("click", fermerPanneauPOI);

// Transforme une clé technique en texte lisible ("nom_rue" → "Nom Rue")
function formaterCle(cle) {
  return cle
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\b\w/g, c => c.toUpperCase());
}

// ── 10. PANNEAU DES RÉSULTATS D'ITINÉRAIRE ────
const panneauResultats  = document.getElementById("panneau-resultats");
const btnResultatsFermer = document.getElementById("resultats-fermer");

btnResultatsFermer.addEventListener("click", () => {
  panneauResultats.style.display = "none";
  supprimerTousLesItineraires();
  sourceCroix.clear();
});

// Affiche "En calcul..." dans une ligne du panneau
function afficherEnCalcul(couleur) {
  document.getElementById("temps-" + couleur).innerHTML =
    `<span class="en-calcul">Calcul…</span>`;
}

// Affiche le résultat final dans une ligne du panneau
function afficherResultat(couleur, meilleur) {
  const props = meilleur.feature.getProperties();
  const nom = props.name || props.Name || props.NAME ||
               props.bezeichnung || props.Bezeichnung ||
               props.nom || props.Nom || "Sans nom";

  const minutes  = Math.round(meilleur.route.duree / 60);
  const km       = meilleur.route.distance.toFixed(1);

  document.getElementById("temps-" + couleur).innerHTML =
    `<strong>${minutes} min</strong> <small>· ${km} km</small>
     <span class="nom-etablissement">${nom}</span>`;
}

// Affiche une erreur dans une ligne du panneau
function afficherErreur(couleur) {
  document.getElementById("temps-" + couleur).innerHTML =
    `<span class="erreur">Aucun résultat</span>`;
}

// ── 11. BARRE D'OUTILS (CASES À COCHER) ───────
// Les cases à cocher permettent d'afficher/masquer chaque service.

document.querySelectorAll(".case-service").forEach(caseACocher => {
  caseACocher.addEventListener("change", () => {
    const couleur = caseACocher.dataset.couleur;

    if (caseACocher.checked) {
      // Si on recoche la case, on réaffiche l'itinéraire déjà calculé
      if (derniersResultats[couleur]) {
        afficherItineraire(derniersResultats[couleur].coords, couleur);
      }
    } else {
      // Si on décoche, on supprime la ligne de la carte
      supprimerItineraire(couleur);
    }
  });
});

// Bouton "Effacer": remet tout à zéro
document.getElementById("btn-effacer").addEventListener("click", () => {
  supprimerTousLesItineraires();
  sourceCroix.clear();
  panneauResultats.style.display = "none";
  fermerPanneauPOI();

  // Remet les résultats à "—"
  ["rouge", "bleu", "vert"].forEach(couleur => {
    document.getElementById("temps-" + couleur).textContent = "—";
    derniersResultats[couleur] = null;
  });
});

// ── 12. CALCUL DE TOUS LES ITINÉRAIRES ────────
// Appelé à chaque clic sur la carte.
// Calcule en parallèle l'itinéraire vers chaque service coché.

function getCouleursCochees() {
  return [...document.querySelectorAll(".case-service:checked")]
    .map(cb => cb.dataset.couleur);
}

async function calculerTousLesItineraires(depuisLv95) {
  const couleursCochees = getCouleursCochees();
  if (!couleursCochees.length) return;

  // Placer la croix orange au point cliqué
  sourceCroix.clear();
  sourceCroix.addFeature(new ol.Feature({
    geometry: new ol.geom.Point(depuisLv95),
  }));

  // Préparer le panneau: afficher "Calcul..." pour les services cochés
  supprimerTousLesItineraires();
  ["rouge", "bleu", "vert"].forEach(couleur => {
    const ligne = document.getElementById("ligne-" + couleur);
    if (couleursCochees.includes(couleur)) {
      ligne.style.display = "flex";
      afficherEnCalcul(couleur);
    } else {
      ligne.style.display = "none";
    }
  });
  panneauResultats.style.display = "block";

  // Lancer tous les calculs en parallèle
  await Promise.all(
    couleursCochees.map(async (couleur) => {
      try {
        const candidats = getCandidatsProches(depuisLv95, couleur);
        if (!candidats.length) {
          afficherErreur(couleur);
          return;
        }

        const meilleur = await trouverPOILePlusRapide(depuisLv95, couleur);
        if (!meilleur?.route) {
          afficherErreur(couleur);
          return;
        }

        // Sauvegarder le résultat (pour les cases à cocher)
        derniersResultats[couleur] = meilleur.route;

        // Afficher l'itinéraire sur la carte si la case est toujours cochée
        const caseACocher = document.querySelector(`.case-service[data-couleur="${couleur}"]`);
        if (caseACocher?.checked) {
          afficherItineraire(meilleur.route.coords, couleur);
        }

        afficherResultat(couleur, meilleur);

      } catch (erreur) {
        console.error("Erreur pour " + couleur, erreur);
        afficherErreur(couleur);
      }
    })
  );
}

// ── 13. GESTION DU CLIC SUR LA CARTE ──────────
// Un clic peut faire deux choses:
// 1. Afficher les infos d'un POI si on clique dessus
// 2. Calculer les itinéraires depuis ce point

carte.on("singleclick", async function (evenement) {
  let clicSurPOI = false;

  // Vérifier si on a cliqué sur un point d'intérêt
  carte.forEachFeatureAtPixel(evenement.pixel, (feature, couche) => {
    if (clicSurPOI || couche === coucheCroix) return;
    if (!couche.get("couleurService")) return;

    clicSurPOI = true;

    // Remettre l'ancien point sélectionné à la normale
    if (featureSelectionnee) {
      featureSelectionnee.setStyle(stylesNormaux[couleurSelectionnee]);
    }

    // Mettre en évidence le nouveau point cliqué
    featureSelectionnee = feature;
    couleurSelectionnee = couche.get("couleurService");
    feature.setStyle(stylesSelectionnes[couleurSelectionnee]);

    // Remplir le panneau d'information
    const info = infoServices[couleurSelectionnee];
    elPoiType.textContent  = info.label;
    elPoiType.style.color  = info.couleurTexte;

    const props = feature.getProperties();
    elPoiNom.textContent = props.name || props.Name || props.NAME ||
                           props.bezeichnung || props.Bezeichnung ||
                           props.nom || props.Nom || "Sans nom";

    // Afficher les propriétés dans un tableau
    const exclure = new Set(["geometry", "name", "Name", "NAME", "nom", "Nom", "bezeichnung", "Bezeichnung"]);
    const entrees = Object.entries(props).filter(([k, v]) => !exclure.has(k) && v != null && v !== "");

    elPoiCorps.innerHTML = "";
    if (!entrees.length) {
      elPoiCorps.innerHTML = "<p>Aucune information supplémentaire.</p>";
    } else {
      const table = document.createElement("table");
      entrees.forEach(([cle, valeur]) => {
        const ligne = document.createElement("tr");
        ligne.innerHTML = `<td>${formaterCle(cle)}</td><td>${valeur}</td>`;
        table.appendChild(ligne);
      });
      elPoiCorps.appendChild(table);
    }

    panneauPOI.style.display = "block";
  });

  // Dans tous les cas, calculer les itinéraires depuis le point cliqué
  await calculerTousLesItineraires(evenement.coordinate);
});

// ── 14. CHARGEMENT DES DONNÉES GEOJSON ────────
// On charge les trois fichiers de données au démarrage de la page.

function chargerGeoJSON(url, style, couleur) {
  fetch(url)
    .then(reponse => {
      if (!reponse.ok) throw new Error("Erreur HTTP " + reponse.status);
      return reponse.json();
    })
    .then(geojson => {
      // Lire les features (les données sont déjà en LV95)
      const features = new ol.format.GeoJSON().readFeatures(geojson, {
        dataProjection:    "EPSG:2056",
        featureProjection: "EPSG:2056",
      });

      const source = new ol.source.Vector({ features });
      sourcesPOI[couleur] = source; // on sauvegarde la source pour les calculs

      const couche = new ol.layer.Vector({ source, style, zIndex: 300 });
      couche.set("couleurService", couleur); // on marque la couche pour identifier les clics
      carte.addLayer(couche);
    })
    .catch(erreur => console.error("Impossible de charger " + url, erreur));
}

// Chargement des trois fichiers de données
chargerGeoJSON("./fire_station.geojson", styleRouge, "rouge");
chargerGeoJSON("./police_v2.geojson",    styleBleu,  "bleu");
chargerGeoJSON("./hospital.geojson",     styleVert,  "vert");
