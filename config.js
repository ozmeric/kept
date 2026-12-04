// Kept live settings. No "staging" line here, ever.
window.KEPT_CONFIG = {
  // accounts (Firebase project kept-f0749, free Spark plan; no storageBucket: receipt photos stay on the phone)
  firebase: {
    apiKey: "AIzaSyALLF4zexLO0MNFXIQfZ4c6itSvitijJL0",
    authDomain: "kept-f0749.firebaseapp.com",
    projectId: "kept-f0749",
    appId: "1:852102779534:web:7deeecb017a09470ed6fdf"
  },
  // Kept services (Cloudflare Worker, worker/): fuel prices, VIN, MPG, recalls, AI brief.
  // Rollback: delete this line and the app uses apiUrl again.
  servicesUrl: "https://api.getkeptapp.net",
  // the new live address: refuses to start if it ever gets a staging config
  liveHosts: ["app.getkeptapp.net"],
  // shown on sign-up ("By creating an account you agree to …") and on the sign-in screen
  privacyUrl: "https://getkeptapp.net/privacy.html",
  termsUrl: "https://getkeptapp.net/terms.html",
  // Apps Script server: still used for bringing data over from the PIN version
  apiUrl: "https://kept.weblinallc.workers.dev/"
};
