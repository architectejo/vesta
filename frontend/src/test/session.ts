import { setSessionTokens, setStoredIdentity } from "../auth/session";

/** Ouvre une session de test dans l'onglet (utilisateur et club donnés). */
export function signInForTest(userId = 1, clubId: number | null = 1, isSuperuser = false): void {
  setSessionTokens({ access: "access-test", refresh: "refresh-test" });
  setStoredIdentity({
    user: {
      id: userId,
      email: `u${userId}@test.invalid`,
      first_name: "Prénom",
      last_name: "Nom",
      is_superuser: isSuperuser,
      must_change_password: false,
      preferred_theme: "classic",
    },
    club:
      clubId === null
        ? null
        : { id: clubId, slug: "demo", name: "Club Test", logo: null, primary_color: "", secondary_color: "" },
  });
}
