import { test, expect, type Page } from "@playwright/test";

/**
 * « Cartes des joueurs » (/club/joueurs) : la page ne défile jamais
 * horizontalement, quelle que soit la largeur (CDC 3.1 et 3.3). L'API est
 * entièrement simulée (page.route) : aucune requête n'atteint le backend.
 */

const STATS = {
  matches_played: 12,
  goals: 5,
  assists: 3,
  yellow_cards: 2,
  red_cards: 0,
  attendance_rate: 85,
  average_rating: "6.8",
};

const PHOTO = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="gray"/><circle cx="150" cy="130" r="80" fill="white"/></svg>',
)}`;

const ROWS = Array.from({ length: 8 }, (_, i) => ({
  membership_id: i + 1,
  first_name: "Jean-Christophe",
  last_name: `Mukendi Tshibangu ${i + 1}`,
  // Une carte sur deux porte une photo (image embarquée), l'autre la silhouette.
  photo: i % 2 === 0 ? PHOTO : null,
  jersey_number: i + 1,
  position: "midfielder",
  position_label: "Milieu",
  position_detail: "",
  overall_rating: null,
  stats: STATS,
  recent_ratings: ["7.5", "6.0"],
  availability: null,
}));

const PLAYER_STATS = {
  membership_id: 1,
  season_id: 1,
  season_label: "2026-2027",
  overall_rating: null,
  stats: STATS,
  radar: {
    axes: ["Technique", "Physique", "Tactique", "Esprit d'équipe", "Discipline collective"].map((label, i) => ({
      key: `a${i}`,
      label,
      value: "7.0",
    })),
  },
  recent_form: [1, 2, 3, 4, 5].map((day) => ({
    date: `2026-11-0${day}`,
    event_type: "match",
    label: "Match contre Association Sportive des Anciens",
    rating: "7.0",
  })),
  attendance: {
    sessions_expected: 20,
    sessions_present: 17,
    late: 2,
    excused: 1,
    absent: 2,
    rate: 85,
    late_counts_as_absent: false,
  },
  discipline: { cards: [], active_suspension: null },
  fitness: null,
  performance: null,
};

const CLUB = {
  id: 1,
  slug: "club-demo",
  name: "Club de démonstration",
  logo: null,
  primary_color: "#0f766e",
  secondary_color: "#f59e0b",
};

const PROFILE = {
  membership_id: 1,
  club: CLUB,
  identity: { first_name: "Paul", last_name: "Président", photo: null },
  roles: [{ role: "president", label: "Président" }],
  capabilities: { can_view_board_dashboard: true },
};

const WIDTHS = [360, 1024, 1280, 1366, 1920];

// Poste sans le navigateur Playwright attendu : `E2E_CHANNEL=chrome`.
if (process.env.E2E_CHANNEL) test.use({ channel: process.env.E2E_CHANNEL });

/** Ouvre la session simulée d'un Président (aucun appel au backend). */
async function openSession(page: Page): Promise<void> {
  await page.addInitScript((club) => {
    window.sessionStorage.setItem("vesta:access", "jeton-simule");
    window.sessionStorage.setItem("vesta:refresh", "jeton-simule");
    window.sessionStorage.setItem(
      "vesta:identity",
      JSON.stringify({
        user: {
          id: 1,
          email: "president@example.test",
          first_name: "Paul",
          last_name: "Président",
          is_superuser: false,
          must_change_password: false,
          preferred_theme: "dark",
        },
        club,
      }),
    );
    window.sessionStorage.setItem("vesta:photo-prompt-seen", "1");
  }, CLUB);
}

test("cartes des joueurs : les squelettes tiennent à deux par ligne à 360 px", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openSession(page);
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    // La liste des cartes ne répond jamais : la page reste en chargement.
    if (path.endsWith("/clubs/players/cards/")) return undefined;
    let body: unknown = { count: 0, results: [], next: null, previous: null };
    if (path.endsWith("/auth/terms/pending/")) body = null;
    else if (path.endsWith("/clubs/profile/me/")) body = PROFILE;
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.goto("/club/joueurs");
  await expect(page.locator("[data-skeleton-card]")).toHaveCount(6);
  const boxes = await page.locator("[data-skeleton-card]").evaluateAll((items) =>
    items.map((item) => {
      const rect = item.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: Math.round(rect.top) };
    }),
  );
  expect(boxes.filter((b) => b.top === boxes[0].top)).toHaveLength(2);
  expect(boxes[0].right).toBeLessThanOrEqual(boxes[1].left);
  expect(Math.max(...boxes.map((b) => b.right))).toBeLessThanOrEqual(360);
});

/** Bandes de statistiques (§6) : nombre de lignes et débordement de la cellule. */
function measureStrips(page: Page) {
  return page.locator("[data-stats-strip]").evaluateAll((strips) =>
    strips.map((strip) => {
      const cell = strip.parentElement!.getBoundingClientRect();
      const rects = Array.from(strip.children, (value) => value.getBoundingClientRect());
      return {
        text: strip.textContent,
        lines: new Set(rects.map((r) => Math.round(r.top))).size,
        height: strip.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(strip).lineHeight),
        outside: rects.some((r) => r.left < cell.left - 0.5 || r.right > cell.right + 0.5),
      };
    }),
  );
}

test("cartes des joueurs : la bande de statistiques tient sur 2 lignes à 360 px, quel que soit le tri", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openSession(page);
  // Valeurs à plusieurs chiffres : le cas le plus large d'une saison.
  const stats = { ...STATS, matches_played: 38, goals: 25, assists: 14, attendance_rate: 100 };
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    let body: unknown = { count: 0, results: [], next: null, previous: null };
    if (path.endsWith("/auth/terms/pending/")) body = null;
    else if (path.endsWith("/clubs/profile/me/")) body = PROFILE;
    else if (path.endsWith("/clubs/players/cards/")) {
      body = {
        count: ROWS.length,
        limit: 24,
        offset: 0,
        has_more: false,
        season_id: 1,
        season_label: "2026-2027",
        seasons: [{ id: 1, label: "2026-2027", is_current: true }],
        can_see_availability: false,
        can_compare: true,
        results: ROWS.map((row) => ({ ...row, stats })),
      };
    }
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.goto("/club/joueurs");
  await expect(page.locator("[data-stats-strip]")).toHaveCount(ROWS.length);

  let current = "Nom";
  for (const [sort, last] of [
    ["Nom", "6,8 note"],
    ["Passes décisives", "14 passes décisives"],
    ["Taux de présence", "100 % de présence"],
  ]) {
    if (sort !== current) {
      await page.getByRole("button", { name: `Trier : ${current}` }).click();
      await page.getByRole("dialog").getByRole("button", { name: sort, exact: true }).click();
      current = sort;
    }
    await expect(page.locator("[data-stats-strip]").first()).toHaveText(`38 matchs · 25 buts · ${last}`);
    for (const strip of await measureStrips(page)) {
      expect(strip.lines, JSON.stringify(strip)).toBeLessThanOrEqual(2);
      expect(strip.height, JSON.stringify(strip)).toBeLessThanOrEqual(2 * strip.lineHeight + 1);
      expect(strip.outside, JSON.stringify(strip)).toBe(false);
    }
    await page.screenshot({ path: `test-results/cartes-bande-${last.replace(/[^a-z]+/gi, "-")}.png` });
  }
});

for (const width of WIDTHS) {
  test(`cartes des joueurs : aucun défilement horizontal à ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 1024 ? 740 : 540 });
    await openSession(page);

    await page.route("**/api/v1/**", (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      let body: unknown = { count: 0, results: [], next: null, previous: null };
      if (path.endsWith("/auth/terms/pending/")) body = null;
      else if (path.endsWith("/clubs/profile/me/")) body = PROFILE;
      else if (path.endsWith("/clubs/players/cards/")) {
        body = {
          count: ROWS.length,
          limit: 24,
          offset: 0,
          has_more: false,
          season_id: 1,
          season_label: "2026-2027",
          seasons: [{ id: 1, label: "2026-2027", is_current: true }],
          can_see_availability: true,
          can_compare: true,
          results: ROWS,
        };
      } else if (path.endsWith("/stats/")) body = PLAYER_STATS;
      return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    });

    await page.goto("/club/joueurs");
    await expect(page.getByRole("heading", { name: "Cartes des joueurs" })).toBeVisible();
    await expect(page.locator("[data-cards-grid] li").first()).toBeVisible();
    if (width >= 1024) {
      await expect(page.getByRole("heading", { name: "Radar des attributs" })).toBeVisible();
    }
    // Laisse les graphiques se mesurer (ResizeObserver) avant de relever.
    await page.waitForTimeout(800);

    const measure = await page.evaluate(() => {
      const doc = document.documentElement;
      const main = document.querySelector("main") as HTMLElement;
      const mainRight = main.getBoundingClientRect().right;
      // Éléments qui sortent de <main> sans être dans un cadre défilant.
      const escaping = Array.from(main.querySelectorAll<HTMLElement>("*"))
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 1 || rect.right <= mainRight + 1) return false;
          for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
            if (getComputedStyle(p).overflowX !== "visible") return false;
          }
          return true;
        })
        .map((el) => `${el.tagName} ${String(el.getAttribute("class")).slice(0, 80)}`);
      // Cadres internes qui défilent horizontalement par accident.
      const grid = document.querySelector("[data-cards-grid]")?.parentElement as HTMLElement;
      return {
        scrollWidth: doc.scrollWidth,
        clientWidth: doc.clientWidth,
        escaping: escaping.slice(0, 5),
        gridOverflow: grid.scrollWidth - grid.clientWidth,
        cardsOverflow: Array.from(document.querySelectorAll<HTMLElement>("[data-cards-grid] li")).filter(
          (li) => li.scrollWidth > li.clientWidth + 1,
        ).length,
      };
    });

    await page.screenshot({ path: `test-results/cartes-${width}.png` });

    // Petite carte (§3.6) : largeur, photo entière dans la carte, aucun mot coupé.
    const cards = await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll<HTMLElement>("[data-cards-grid] li .player-trading-card"));
      const widths = items.map((card) => Math.round(card.getBoundingClientRect().width));
      const photosOutside = items.filter((card) => {
        const outer = card.getBoundingClientRect();
        const inner = card.querySelector("[data-card-photo]")!.getBoundingClientRect();
        return (
          inner.width < 100 ||
          Math.abs(inner.width - inner.height) > 1 ||
          inner.left < outer.left ||
          inner.right > outer.right ||
          inner.top < outer.top ||
          inner.bottom > outer.bottom
        );
      }).length;
      const cutWords: string[] = [];
      for (const card of items) {
        for (const block of Array.from(card.querySelectorAll(".player-trading-card__words"))) {
          const node = block.firstChild!;
          // Un « mot » s'arrête à une espace ou juste après un trait d'union.
          for (const match of (node.textContent ?? "").matchAll(/[^\s-]+-?/g)) {
            const range = document.createRange();
            range.setStart(node, match.index);
            range.setEnd(node, match.index + match[0].length);
            const lines = new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top)));
            if (lines.size > 1) cutWords.push(match[0]);
          }
        }
      }
      const tops = Array.from(document.querySelectorAll<HTMLElement>("[data-cards-grid] li"), (li) => li.offsetTop);
      const perRow = tops.filter((top) => top === tops[0]).length;
      return { count: items.length, widths, perRow, photosOutside, cutWords };
    });
    expect(cards.count).toBe(ROWS.length);
    // §6 : deux cartes par ligne à 360 et 1024 px.
    if (width === 360 || width === 1024) expect(cards.perRow, JSON.stringify(cards)).toBe(2);
    expect(Math.min(...cards.widths), JSON.stringify(cards)).toBeGreaterThanOrEqual(132);
    expect(Math.max(...cards.widths), JSON.stringify(cards)).toBeLessThanOrEqual(168);
    expect(cards.photosOutside).toBe(0);
    expect(cards.cutWords).toEqual([]);
    await page.locator("[data-cards-grid] li").first().screenshot({ path: `test-results/cartes-sm-${width}.png` });
    expect(measure.scrollWidth, JSON.stringify(measure)).toBeLessThanOrEqual(measure.clientWidth);
    expect(measure.escaping).toEqual([]);
    if (width >= 1024) expect(measure.gridOverflow, JSON.stringify(measure)).toBeLessThanOrEqual(0);
  });
}
