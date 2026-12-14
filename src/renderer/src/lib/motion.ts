/** 'auto' when the Reduced motion setting is on, so scripted scrolls jump instead of gliding. */
export function scrollBehavior(): ScrollBehavior {
  return document.documentElement.dataset.motion === 'reduce' ? 'auto' : 'smooth'
}
