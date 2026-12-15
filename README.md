# ⛽ Gazolinao

Carte interactive + liste des carburants les moins chers autour de vous.
Données officielles : [prix-carburants.gouv.fr](https://www.prix-carburants.gouv.fr/) via l'API ouverte
`data.economie.gouv.fr` (CORS ouvert, sans clé) — **site 100 % statique, aucun backend**.

## Fonctions
- **Me suivre** (bouton boussole sur la carte) : la carte vous suit en roulant et actualise les stations autour de vous ; faire glisser la carte met le suivi en pause, un toucher recentre.
- **Mon plein** (puce ⛽) : capacité du réservoir + niveau actuel → litres à mettre ; chaque station affiche le coût du plein en € et l'écart en € vs la moyenne.
- **Favoris** (onglet ★) : étoile ☆ dans la fiche d'une station ; onglet dédié avec prix actuels et évolution du prix. L'historique est enregistré sur l'appareil à chaque ouverture (l'API officielle ne fournit pas d'historique) ; favoris et historique sont propres à chaque appareil.
- **Onglet « Itinéraire »** : départ A (vide = ma position) → arrivée B ; calcule le trajet (OSRM, serveur de secours inclus),
  puis liste les stations situées à ≤ 1/3/5/10 km de la route, triées par prix ou par position (km parcourus).
  « Passer par cette station » ouvre Plans/Google Maps avec A → station → B.
  La base complète (~9 800 stations, 1,6 Mo) est téléchargée une fois et gardée 45 min sur l'appareil.
- Mobile-first : carte plein écran + liste « bottom sheet » glissable
- Géolocalisation, ou recherche d'une ville/adresse (API Adresse data.gouv.fr)
- 6 carburants (Gazole, E10, SP95, SP98, E85, GPLc), rayon 3–40 km, tri prix / distance
- Pastilles colorées vert → rouge, la moins chère en évidence, fraîcheur du prix, itinéraire (Plans sur iPhone)
- PWA installable, fonctionne hors-ligne (dernier résultat en cache), mode sombre
- Raccourcis d'icône (`?fuel=gazole|e10|sp98`)

## Déployer (PWA = HTTPS obligatoire)
Déposez ce dossier tel quel sur n'importe quel hébergement statique HTTPS :
GitHub Pages, Netlify, Cloudflare Pages, Vercel… (pas de build).
Test local : `python3 -m http.server 8000` puis http://localhost:8000

## Installer sur iPhone
Safari → ouvrir le site → **Partager → Sur l'écran d'accueil**.

## Widget iPhone
Une PWA ne peut pas créer de widget iOS (limite d'Apple : il faut une app native, WidgetKit).
Solution sans compte développeur : l'app gratuite **Scriptable**.
1. Installer *Scriptable* (App Store) → `+` → coller `scriptable/PrixCarburant.js`, nommer « Gazolinao ».
2. Remplacer `SITE_URL` par l'adresse de votre PWA.
3. Écran d'accueil → appui long → `+` → Scriptable → choisir le widget → *Modifier* :
   Script = Carburant, **When Interacting = Run Script**, Parameter = `gazole` (ou `e10,8`…).
4. Autorisez la localisation « Toujours » ou « Lors de l'utilisation » pour Scriptable.
Il affiche les 2–3 stations les moins chères autour de vous et ouvre la PWA au toucher.
(Un vrai widget natif App Store nécessiterait une app Swift + compte Apple Developer, 99 €/an.)


## 🚗 Véhicules (2 par personne)
Menu en entonnoir Marque → Modèle → Motorisation, ou saisie manuelle. Stocké sur l'appareil uniquement.
- Consommation : base ouverte ADEME *Car Labelling* (WLTP, +15 % pour l'usage réel), régénérée chaque semaine dans `vehicles.json` (`scripts/build_vehicles.py`). Modèles récents seulement.
- **Réservoir : aucune base ouverte ne le publie** → estimation depuis la consommation, toujours modifiable.
- Onglet Itinéraire : coût du trajet ; listes : coût du plein par station.
