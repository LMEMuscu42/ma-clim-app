# Ma clim

Une télécommande 3D sur iPhone pour les clims Airton Wi-Fi (Smart Life / Tuya).
La clim s'affiche en 3D et suit ce que tu fais : le volet s'ouvre, le souffle devient bleu ou orange selon le mode, et le balayage est animé. Elle gère deux clims (haut et bas), avec un widget et Siri.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/LMEMuscu42/ma-clim/tree/main)

```
iPhone  →  ma-clim.xxx.workers.dev (appli + relais, gratuit)  →  cloud Tuya  →  clim
```

## Installer (4 étapes)

1. **Tuya** : sur [platform.tuya.com](https://platform.tuya.com), crée un projet Cloud (Smart Home, Central Europe). Dans *Devices* → *Link App Account*, scanne le QR code avec Smart Life. Note l'Access ID, l'Access Secret et les 2 Device ID.
2. **Cloudflare** : touche le bouton ci-dessus, connecte GitHub, colle tes valeurs Tuya et invente une `APP_KEY`. Touche ensuite *Deploy*.
3. **iPhone** : ouvre `https://ma-clim.<toi>.workers.dev` dans Safari, puis Partager → *Sur l'écran d'accueil*. Dans l'appli, touche la roue crantée et entre ta `APP_KEY`.
4. **Widget (facultatif)** : dans l'appli gratuite Scriptable, colle `widget/ma-clim-widget.js` et lance-le une fois. Ajoute ensuite le widget Scriptable avec le paramètre `haut` ou `bas`.

Marche/arrêt avec Siri : dans Raccourcis, ajoute l'action *Obtenir le contenu de l'URL* avec l'adresse `https://ma-clim.<toi>.workers.dev/toggle?unit=haut&power=on&key=TA_APP_KEY`.

## Si une commande ne marche pas
Ouvre `/spec?unit=haut&key=TA_APP_KEY`. La page liste les commandes de ta clim. Si les noms ne correspondent pas, corrige la table `CODES` dans `src/worker.js`.

## Fichiers
- `public/` : l'appli (HTML + Three.js, sans build)
- `src/worker.js` : le relais Tuya. Il signe les requêtes et garde tes clés dans Cloudflare.
- `widget/` : le widget Scriptable
- `extras/worker-ac-freedom.js` : un relais pour les clims qui passent par AC Freedom (API non officielle)

Tes clés ne vont jamais dans le dépôt : elles restent dans Cloudflare.
