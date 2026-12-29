// The characters of agents and their colours, as the picker says them.
// Each row: English, German, Spanish, French, Portuguese. Polish is the key.
export const faceMessages = {
  'Postać': ['Character', 'Figur', 'Personaje', 'Personnage', 'Personagem'],
  'Kolor {n}': ['Color {n}', 'Farbe {n}', 'Color {n}', 'Couleur {n}', 'Cor {n}'],

  'Ośmiorniczka': ['Octopus', 'Oktopus', 'Pulpo', 'Poulpe', 'Polvo'],
  'Duszek': ['Ghost', 'Gespenst', 'Fantasma', 'Fantôme', 'Fantasma'],
  'Kostka': ['Cube', 'Würfel', 'Cubo', 'Cube', 'Cubo'],
  'Kulka': ['Ball', 'Kugel', 'Bola', 'Boule', 'Bola'],
  'Kropelka': ['Droplet', 'Tropfen', 'Gota', 'Goutte', 'Gota'],
  'Piramidka': ['Pyramid', 'Pyramide', 'Pirámide', 'Pyramide', 'Pirâmide'],
  'Gwiazdka': ['Star', 'Stern', 'Estrella', 'Étoile', 'Estrela'],
  'Chmurka': ['Cloud', 'Wolke', 'Nube', 'Nuage', 'Nuvem'],
} satisfies Record<string, readonly [string, string, string, string, string]>;
