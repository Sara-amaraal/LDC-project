// All the "choices" live here. Later, Ollama can rewrite these traits
// (e.g. from a personality description) without touching the physics.
const personality = {
  weights: { idle: 4, walk: 5, jump: 1, chase: 1.5, sleep: 0.5 }, // how often each action is picked
  climbChance: 0.4,                       // when it reaches a screen edge
  grabChance: 0.6                        // when the cursor passes a window he's on
};

function decide() {
  const entries = Object.entries(personality.weights);
  let r = Math.random() * entries.reduce((sum, [, w]) => sum + w, 0);
  const [action] = entries.find(([, w]) => (r -= w) < 0) || entries[0];
  return { action, seconds: 2 + Math.random() * 4 };
}

const wantsToClimb = () => Math.random() < personality.climbChance;

const wantsToGrab = () => Math.random() < personality.grabChance;

module.exports = { personality, decide, wantsToClimb, wantsToGrab };
