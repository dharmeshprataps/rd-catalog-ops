/** Shared, versioned appearance contract. No user-supplied code or CSS. */
export const DEFAULT_THEME = Object.freeze({
  schemaVersion: 1,
  layout: 'boutique', palette: 'rose', font: 'serif', gridColumns: 2,
  imageFit: 'contain', imageAspect: 'portrait', headline: '', subheading: '',
  featuredProductIds: [],
  sections: ['hero','featured','collections','products','reels','about'].map(id=>({id,enabled:true})),
});

export const V2_PREFIX = '/api/v2';
export const MAX_PROFILE_POSTS = 100;
export const DEFAULT_PROFILE_POSTS = 30;
