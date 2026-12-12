// Coordinates follow the original 725 x 173 brand artboard.
export const ring = `M103 14 H79
 C40.8 14 10 44.9 10 83 S40.8 152 79 152 H116
 C152 152 181 122.5 181 86 V81 Q181 68 168 68 H125
 Q121 68 121 72 V93 Q121 97 125 97 H149
 C144.7 111.4 131 122 115 122 H78
 C57.3 122 40.5 104.1 40.5 83 S57.3 45.5 78 45.5 H103
 Q108 45.5 108 40.5 V19 Q108 14 103 14 Z`;
export const spine = 'M80 30 H79 A53 53 0 0 0 79 136 H115 C143 136 165 112 165 83 H119';
export const tab = 'M126 24 V19 Q126 13 132 13 H152 Q156 13 158 17 L161 22 H131 Q128 22 126 24 Z';

// Round the three corners while pulling the right edge into a point.
export function play(p: number) {
  const tip = 17 * (1 - p);
  return `M-13 -15 Q-13 -22 -6 -18
    L${17 + 3 * p} ${-4 - tip * .65} Q${24 + 2 * p} 0 ${17 + 3 * p} ${4 + tip * .65}
    L-6 18 Q-13 22 -13 15 Z`;
}
