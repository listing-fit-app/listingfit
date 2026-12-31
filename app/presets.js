// size: longest side of the output in pixels
// fill: share of the frame the product takes when it sits on a white background
// min: below this the marketplace refuses the photo or ranks it lower
// good: below this the photo is accepted but buyers get little or no zoom
export const PRESETS = [
  { id: 'amazon', name: 'Amazon', size: 2000, fill: 0.85, min: 500, good: 1000, maxBytes: 5_000_000, needsWhite: true,
    note: 'Pure white background, product at 85% of the frame' },
  { id: 'etsy', name: 'Etsy', size: 2000, fill: 0.9, min: 635, good: 2000, maxBytes: 1_000_000, needsWhite: false,
    note: '2000 px, under 1 MB so uploads finish' },
  { id: 'ebay', name: 'eBay', size: 1600, fill: 0.9, min: 500, good: 1600, maxBytes: 5_000_000, needsWhite: false,
    note: '1600 px, no added borders' },
  { id: 'shopify', name: 'Shopify', size: 2048, fill: 0.9, min: 1, good: 1000, maxBytes: 5_000_000, needsWhite: false,
    note: '2048 px' }
];
