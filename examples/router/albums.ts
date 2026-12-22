const image = import.meta.glob<string>('./images/*', { eager: true, query: '?url', import: 'default' });
const photo = (id: string, alt: string) => ({ id, alt, src: image[`./images/${id}.png`] ?? image[`./images/${id}.svg`] });

export const ALBUMS = [
  { id: 'gradients', title: 'Gradients', photos: [photo('dawn', 'Dawn'), photo('noon', 'Noon'), photo('dusk', 'Dusk'), photo('night', 'Night')] },
  { id: 'shapes', title: 'Shapes', photos: [photo('hills', 'Hills'), photo('rings', 'Rings'), photo('noon', 'Noon')] },
  { id: 'dark', title: 'After dark', photos: [photo('night', 'Night'), photo('dusk', 'Dusk'), photo('rings', 'Rings')] },
];
