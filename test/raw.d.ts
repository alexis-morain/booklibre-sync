// Un fichier importé en texte (`?raw`, Vite) : les tests lisent wrangler.toml, .gitignore et le code.
declare module "*?raw" {
  const texte: string;
  export default texte;
}
