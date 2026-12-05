/** Product name shown where no shop's own name applies (browser tab fallback, login fallback). One setting for every
 *  business type: VITE_APP_NAME at build time (the same value the policy pages use). */
export const APP_NAME: string = (import.meta.env.VITE_APP_NAME || "").trim() || "Shop Billing";
