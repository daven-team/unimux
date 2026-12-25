// The characters of agents and their colours, as the picker says them.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const faceMessages = {
  'Postać': ['Character', 'Figur', 'Personaje', 'Personnage', 'Personagem'],
  'Kolor {n}': ['Color {n}', 'Farbe {n}', 'Color {n}', 'Couleur {n}', 'Cor {n}'],

  'Sowa': ['Owl', 'Eule', 'Búho', 'Hibou', 'Coruja'],
  'Kot': ['Cat', 'Katze', 'Gato', 'Chat', 'Gato'],
  'Miś': ['Bear', 'Bär', 'Oso', 'Ours', 'Urso'],
  'Robot': ['Robot', 'Roboter', 'Robot', 'Robot', 'Robô'],
  'Kiełek': ['Sprout', 'Sprössling', 'Brote', 'Pousse', 'Rebento'],
  'Jeżyk': ['Hedgehog', 'Igel', 'Erizo', 'Hérisson', 'Ouriço'],
  'Żabka': ['Frog', 'Frosch', 'Rana', 'Grenouille', 'Rã'],
  'Królik': ['Rabbit', 'Hase', 'Conejo', 'Lapin', 'Coelho'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
