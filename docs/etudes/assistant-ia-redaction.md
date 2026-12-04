# Étude : assistant IA de rédaction des messages officiels (CDC 10.3 n° 183)

Étude technique et financière pour décider. Rien n'est codé. Tarifs et politiques consultés le **03/12/2026**.

## 1. Avis : oui, sous conditions

**Pourquoi oui**

- Le coût de l'API est très faible avec `claude-haiku-5-5` : quelques centimes de dollar par club et par mois.
- L'intégration est simple : un appel HTTPS par demande, sans processus permanent ni WebSocket (CDC 6.5).
- Le risque métier est limité : l'IA propose, un humain relit et envoie. Elle ne décide rien et ne lit aucune donnée du club.

**Conditions avant la mise en service**

1. **Juriste** : l'envoi de texte à un prestataire étranger doit être validé au regard du Code du numérique de la RDC (CDC 7.5) et inscrit dans les CGU.
2. **Accepter une limite** : aucun filtre ne garantit qu'aucun nom ne partira (voir 5).
3. **Essai de qualité** : 20 sujets fictifs rédigés avec les deux modèles et notés à l'aveugle par vous ou un Secrétaire. La qualité du français de Haiku n'a pas été testée.
4. **Plafond de dépense** fixé dans la console Anthropic, en plus des quotas de Vesta.
5. **Mesure du délai** depuis l'hébergement réel, avec plusieurs demandes en même temps.

## 2. Comparaison des deux modèles

Source des prix : <https://platform.claude.com/docs/en/about-claude/pricing> (consultée le 03/12/2026). Dollars US, par million de tokens (un token est un morceau de mot).

| | `claude-haiku-5-5` | `claude-sonnet-5-5` |
| --- | --- | --- |
| Entrée (texte envoyé) | 0,10 $ (demande jusqu'à 100 000 tokens) | 2 $ |
| Sortie (texte reçu) | 0,50 $ | 10 $ |
| Coût relatif | 1 | 20 fois plus |
| Vitesse annoncée ([modèles](https://platform.claude.com/docs/en/about-claude/models/overview)) | « la plus rapide » | « rapide » |
| Positionnement annoncé | gros volumes, tâches simples | meilleur compromis vitesse et intelligence |
| Réflexion interne (facturée comme de la sortie) | désactivable | réductible, avec un autre réglage |
| Retrait annoncé | pas avant le 07/10/2027 | pas avant le 28/09/2027 |

**Proposition : Haiku par défaut.** Les messages sont courts et relus. Le nom du modèle est placé en variable d'environnement : passer à Sonnet ne demande qu'un petit réglage prévu dans le service, mais impose de revoir le quota et le prix (voir 3). Prévoir aussi un changement de modèle vers fin 2027.

## 3. Coûts

### 3.1 Coût d'une rédaction

Hypothèses (estimations prudentes, **non mesurées**) :

- une rédaction = 1 premier jet + 2 reprises (« plus court », « plus cordial ») = **3 demandes** ;
- entrée du premier jet = consignes fixes (environ 500 tokens) + sujet, ton et contexte ;
- une reprise renvoie les consignes, la demande, le dernier texte et la correction souhaitée, sans l'historique complet ;
- réflexion interne désactivée ; ni cache ni traitement par lots.

| Type | Premier jet (entrée / sortie) | Chaque reprise | Total 3 demandes | Haiku | Sonnet |
| --- | --- | --- | --- | --- | --- |
| Communiqué (environ 300 mots) | 800 / 600 | 1 500 / 600 | 3 800 / 1 800 | **0,0013 $** | **0,026 $** |
| Message de chat | 700 / 150 | 950 / 150 | 2 600 / 450 | **0,0005 $** | **0,010 $** |
| Convocation d'AG avec ordre du jour | 1 000 / 900 | 2 000 / 900 | 5 000 / 2 700 | **0,0019 $** | **0,037 $** |

Exemple de calcul (communiqué, Haiku) : 3 800 × 0,10 / 1 000 000 + 1 800 × 0,50 / 1 000 000 = 0,00128 $.

### 3.2 Coût par club et par mois

| Usage (rédactions par mois) | Demandes | Haiku | Sonnet |
| --- | --- | --- | --- |
| Faible : 4 communiqués, 8 chats, 1 AG | 39 | **0,011 $** | **0,22 $** |
| Moyen : 12 communiqués, 40 chats, 1 AG | 159 | **0,037 $** | **0,73 $** |
| Intensif : 30 communiqués, 150 chats, 2 AG | 546 | **0,11 $** | **2,30 $** |

**Pire cas par demande** (taille bloquée par Vesta à environ 4 000 tokens en entrée et 1 500 en sortie) : 0,00115 $ avec Haiku, 0,023 $ avec Sonnet.

### 3.3 Quota proposé

**Il n'existe aujourd'hui aucun niveau ni tarif de licence** (CDC 1.4, 10.2 n° 20 ; `backend/apps/licences/models.py` : des dates et un statut). Le quota est donc proposé par **statut** de licence. Il compte les **demandes**, reprises comprises.

| Statut de licence | Par club et par jour | Par club et par mois | Par utilisateur et par jour |
| --- | --- | --- | --- |
| Essai | 10 | 100 | 10 |
| Active | **40** | **600** | 15 |
| Expirée, en période de grâce | 10 | 100 | 10 |
| Lecture seule, suspendue, résiliée | 0 | 0 | 0 |

600 par mois couvre l'usage intensif ci-dessus. Si des formules sont créées plus tard, le quota deviendra une propriété de la formule.

| Pire cas mensuel d'un club actif (600 demandes de taille maximale) | Haiku | Sonnet |
| --- | --- | --- |
| Coût API maximal | **0,69 $** | **13,80 $** |
| Coût à 600 demandes de taille habituelle | environ 0,14 $ | environ 2,80 $ |

### 3.4 Répercussion dans le prix des licences

Faute de prix de licence existant, la proposition est un **supplément inclus d'office** dans toute future licence payante (décision du client : IA incluse, non vendue à part) :

- **Haiku : 1 $ par club et par mois (12 $ par an).** C'est environ 1,4 fois le pire cas et 9 fois l'usage intensif. La marge couvre une hausse de tarif, les taxes, les frais de carte, des hypothèses de tokens trop basses et une partie de la maintenance.
- **Sonnet** : 5 $ par club et par mois **avec un quota réduit à 200 demandes** (pire cas 4,60 $). Avec 600 demandes, le pire cas (13,80 $) imposerait environ 20 $.
- Le **développement** (section 4) n'est pas amorti dans ces chiffres : cela dépend de votre coût journalier et du nombre de clubs.
- Les licences d'**essai** coûtent au maximum 0,12 $ par mois avec Haiku, à votre charge.

À l'échelle de 50 clubs en usage moyen : environ 1,80 $ par mois avec Haiku, 37 $ avec Sonnet.

Paiement : en dollars, par achat de crédit (5 $ au minimum) ou carte, sans offre gratuite. Un nouveau compte peut démarrer avec des limites réduites ; le palier « Start » plafonne à 500 $ par mois ([limites](https://platform.claude.com/docs/en/api/rate-limits), 03/12/2026). Les limites de débit publiées pour ce palier (4 000 demandes par minute) sont très au-dessus du besoin. La RDC et la France figurent parmi les [pays pris en charge](https://www.anthropic.com/supported-countries) (03/12/2026).

## 4. Intégration

### 4.1 Fonctionnement

1. Dans la modale existante, bouton « Aide à la rédaction » : sujet (300 caractères au plus) et ton choisi dans une courte liste.
2. L'API Django vérifie le rôle, le club actif, la licence, l'interrupteur, le quota et le contenu (section 5).
3. Elle appelle Claude avec le SDK officiel `anthropic` (à ajouter à `requirements.txt`), depuis un `services.py`.
4. Le texte revient dans le champ de la modale. L'utilisateur le relit, le modifie et publie avec le bouton habituel.

Rôles (confirmé par le client le 04/12/2026) : bureau seulement (Président, VP, DS, Trésorier, adjoint, Intendant, Secrétaire), et uniquement là où la personne a déjà le droit d'écrire (communiqués et AG : Président, VP, Secrétaire).

**Point découvert** : dans le logiciel actuel, une AG n'a **pas de champ « texte de convocation »** (type, date, heure, lieu, ordre du jour). Il faut décider où va le texte proposé (question 1).

### 4.2 Contraintes de l'hébergement

| Sujet | Proposition |
| --- | --- |
| Délai maximal | 20 s côté Django, aucune relance automatique (`max_retries=0`), pour éviter une attente et une facture doublées. L'interface attend un peu plus (25 s) avec un loader. |
| Demandes simultanées | Chaque appel occupe un processus de l'application pendant toute l'attente. Limiter à **2 appels en cours pour toute la plateforme** et 1 par utilisateur ; au-delà, refus immédiat. À ajuster après mesure : le nombre de processus disponibles sur l'hébergement n'est pas connu. |
| Base de données | Réserver le quota dans une transaction courte **avant** l'appel, le rendre en cas d'échec technique. Aucune transaction ouverte pendant l'appel. À vérifier aussi sur MySQL/MariaDB (verrouillage). |
| Taille | Entrée limitée par le nombre de caractères, sortie limitée à 1 500 tokens. |
| Clé | `ANTHROPIC_API_KEY` en variable d'environnement seulement, jamais dans un fichier de réglages, le dépôt ou le navigateur. Sans clé : fonction désactivée, le reste de Vesta marche. |
| Interrupteur | Superuser : coupure générale et coupure par club, via une modale, avec motif, journalisée. La licence active suffit pour l'activation normale. |
| Journal (règle 6) | Auteur, club, type de message, résultat (réussi, bloqué, refusé, erreur), modèle, nombre de tokens. **Jamais** le sujet ni le texte, y compris dans les journaux techniques. |
| Stockage | Les propositions ne sont pas enregistrées. |

### 4.3 Messages d'erreur

| Cas | Message affiché |
| --- | --- |
| Délai dépassé ou service indisponible | « L'aide à la rédaction ne répond pas. Réessayez plus tard ou rédigez le message vous-même. » |
| Trop d'appels en cours | « L'aide à la rédaction est très demandée. Réessayez dans une minute. » |
| Quota atteint | « Votre club a atteint sa limite de demandes pour aujourd'hui (ou ce mois-ci). » |
| Contenu bloqué | « Retirez les noms de personnes, les montants et les informations de santé. Vous les ajouterez dans le texte proposé. » |
| Refus du modèle ou réponse incomplète | « Aucun texte n'a pu être proposé pour ce sujet. Reformulez votre demande. » |
| Désactivée, ou plafond de dépense atteint | « L'aide à la rédaction est momentanément désactivée. » |

Une erreur ne ferme jamais la modale et n'efface pas ce qui a été saisi.

### 4.4 Charge de développement (estimation)

| Lot de travail | Jours |
| --- | --- |
| Backend : service, quota, filtres, droits, interrupteur, journal | 3 |
| Interface : composant commun dans les 3 modales, états, 360 px | 2 |
| Espace Superuser : interrupteur et consommation par club | 1 |
| Tests (dont étanchéité entre clubs, API simulée) | 1,5 |
| Essai de qualité, mesure du délai, audits et corrections, CGU et CDC | 1,5 |
| **Total** | **environ 9 jours de développeur** (fourchette 8 à 11) |

Hors total : relecture juridique, et l'éventuel champ « convocation » des AG (environ 1 jour de plus).

## 5. Confidentialité et risques

### 5.1 Comment empêcher réellement l'envoi de données

On ne peut pas le garantir avec un champ de texte libre. On réduit le risque par couches :

1. **Vesta n'ajoute aucune donnée** : le message envoyé contient seulement les consignes, le type, le ton, le sujet saisi et le texte à reprendre. Le service ne lit ni joueurs, ni trésorerie, ni dossiers médicaux.
2. **Contrôle sur le serveur avant tout envoi**, qui bloque : noms, prénoms et surnoms connus des membres du club actif (sans tenir compte des accents ni des majuscules) ; adresses e-mail et numéros de téléphone ; montants ; une liste de mots médicaux.
3. **Le même contrôle sur chaque reprise** : le texte renvoyé peut contenir un nom ajouté à la main entre-temps.
4. **Champs à compléter** : le modèle écrit `[NOM]`, `[MONTANT]`, `[DATE]` ; l'utilisateur les remplit après. La publication est bloquée tant qu'il en reste.
5. **Avertissement** sous le champ : « N'écrivez ni nom, ni montant, ni information de santé. Ce texte est envoyé à un prestataire d'IA. »

**Ce qui passera quand même** : un nom mal orthographié, un surnom inconnu, une personne extérieure, une allusion (« notre gardien opéré lundi »). Il y aura aussi de fausses alertes (prénoms qui sont des mots courants).

### 5.2 Ce que fait le fournisseur

| Point | Politique officielle |
| --- | --- |
| Conservation habituelle | Entrées et réponses de l'API supprimées sous **30 jours**, sauf exceptions ([politique de conservation](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data)) |
| Contenu signalé comme contraire aux règles d'usage | Jusqu'à **2 ans** ; scores de contrôle jusqu'à 7 ans (même page) |
| Retours envoyés à Anthropic | 5 ans (même page) : ne rien envoyer depuis Vesta |
| Entraînement | Les conditions commerciales interdisent à Anthropic d'entraîner ses modèles sur le contenu des clients ([conditions](https://www.anthropic.com/legal/commercial-terms)) |
| Conservation nulle | Possible sur accord avec Anthropic, non acquise d'office ; le contenu signalé reste conservable ([API et conservation](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention)) |

Pages consultées le 03/12/2026. À faire lire au juriste, avec l'accord de traitement des données (DPA) qui accompagne les conditions.

### 5.3 CGU et autres garde-fous

- **CGU** : indiquer le prestataire (Anthropic), ce qui est envoyé, la conservation, l'interdiction de saisir des données personnelles et le fait que le texte peut contenir des erreurs (les conditions d'Anthropic demandent d'en avertir les utilisateurs). Une nouvelle version des CGU **redemande l'acceptation à tous** (10.2 n° 27).
- **Relecture humaine obligatoire** : l'IA remplit un champ ; elle n'a aucun moyen de publier. Mention visible : « Texte proposé par une IA : vérifiez les faits, les dates et le lieu. »
- **Marque blanche** : le texte est écrit au nom du club connecté, lu depuis l'API, sans nom écrit en dur.
- **Règle 19** (jamais « IMARA TECH Group ») : ce nom n'est jamais envoyé au modèle ni recopié dans les consignes. Si un contrôle de la réponse est ajouté, il réutilise la mention du pied de page sans la dupliquer.
- **Consignes détournées** : un utilisateur peut tenter de faire écrire autre chose. L'effet est limité (aucun outil, aucun accès aux données), couvert par les rôles et les quotas.
- **Dépendance** : panne, changement de prix, retrait de modèle ou compte suspendu coupent l'aide, jamais la rédaction manuelle.
- **Clé volée** : plafond de dépense dans la console, clé dédiée à Vesta, remplaçable.

## 6. Questions à trancher

| N° | Question | Proposition par défaut |
| --- | --- | --- |
| 1 | AG : où va le texte, sans champ « convocation » ? | Ajouter un message de convocation facultatif, repris dans la notification. À valider comme évolution du 4.15. |
| 2 | Modèle ? | `claude-haiku-5-5`, confirmé par l'essai à l'aveugle. |
| 3 | Quota ? | Tableau 3.3 ; une reprise compte pour une demande ; remise à zéro selon le fuseau du club. |
| 4 | Supplément dans le prix des licences ? | 1 $ par club et par mois (Haiku). La grille de licences elle-même reste à créer (10.2 n° 20). |
| 5 | Période de grâce : IA disponible ? | Oui, avec le quota d'essai. |
| 6 | Contenu détecté : bloquer ou seulement avertir ? | Bloquer. |
| 7 | Envoyer le nom du club ? | Non : envoyer `[CLUB]` et remplacer sur le serveur. Même résultat attendu, moins de données sorties (le cadrage initial prévoyait de l'envoyer). |
| 8 | « Membres de l'administration » : les rôles du bureau seulement, sans le Coach, y compris dans les deux canaux du chat (canaux déjà décidés) ? | **Tranché le 04/12/2026 : oui**, les seuls rôles du bureau. |
| 9 | Superuser en Ghost Mode ? | Pas d'accès à l'aide à la rédaction. |
| 10 | Langue ? | Français uniquement. |
| 11 | Demander la conservation nulle à Anthropic ? | Pas au lancement ; à réexaminer selon l'avis du juriste. |
| 12 | Au nom de qui est le compte Anthropic ? | L'Éditeur, un seul compte, clé réservée à Vesta, plafond initial de 20 $ par mois, relevé avec le nombre de clubs. |

## 7. Non vérifié

- Qualité réelle des textes en français et nombre réel de tokens (à mesurer pendant l'essai).
- Délai de réponse et nombre de processus sur l'hébergement, délai maximal imposé par le serveur web.
- Taxes, frais bancaires et acceptation du moyen de paiement.
- Limites exactes d'un compte neuf.
- Conformité au droit congolais et contenu de l'accord de traitement des données (non lu).
- Les usages mensuels des clubs sont des hypothèses : aucune mesure réelle.
