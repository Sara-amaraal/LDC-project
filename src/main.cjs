const { app, BrowserWindow, ipcMain, screen, Menu } = require('electron');
const path = require('path');
const brain = require('./brain.cjs');

const SIZE = 128;            // sprite window size
const FPS = 30;
const GRAVITY = 1800;        // px/s²
const WALK = 60, CLIMB = 45; // px/s
const BORDER = 7;            // invisible resize border around Windows 10 windows

let win;
let platforms = [];          // window tops, front to back
const mouse = { x: 0, y: 0, speed: 0, near: false, cooldown: 0 };
const pet = { x: 200, y: 0, vx: 0, vy: 0, dir: 1, state: 'fall', time: 0, ground: null, grab: null };

async function watchWindows() {
  const { openWindows } = await import('get-windows'); // ESM only
  const poll = async () => {
    try {
      const list = await openWindows();
      platforms = list
        .filter(w => w.owner.processId !== process.pid)
        .map(w => {
          // get-windows gives physical pixels, Electron wants scaled ones
          const b = process.platform === 'win32' ? screen.screenToDipRect(null, w.bounds) : w.bounds;
          return { id: w.id, title: w.title, left: b.x + BORDER, right: b.x + b.width - BORDER,
                   top: b.y, bottom: b.y + b.height };
        })
        .filter(p => p.title && p.title !== 'Program Manager' &&
                     p.right - p.left > 200 && p.bottom - p.top > 100 && p.top > -10000);
    } catch (err) {
      console.error('get-windows:', err.message);
    }
    setTimeout(poll, 250);
  };
  poll();
}

// Is this spot of the window's top edge visible, i.e. not covered by a window in front?
function visible(p, x) {
  const front = platforms.slice(0, platforms.indexOf(p));
  return !front.some(o => x >= o.left && x <= o.right && p.top >= o.top && p.top <= o.bottom);
}

function setState(state, seconds = 0) {
  pet.state = state;
  pet.time = seconds;
}

// Jump so the top of the arc lands on the cursor
function leap() {
  const rise = Math.max(pet.y - (mouse.y - 20), 40) + 20;
  const vy = -Math.sqrt(2 * GRAVITY * rise);
  const vx = (mouse.x - (pet.x + SIZE / 2)) / (-vy / GRAVITY);
  pet.dir = Math.sign(vx) || 1;
  fall(vx, vy);
  pet.leaping = true;
  mouse.cooldown = 8;
}

function fall(vx = 0, vy = 0) {
  Object.assign(pet, { vx, vy, ground: null, leaping: false });
  setState('fall');
}

function step(dt) {
  const cursor = screen.getCursorScreenPoint();
  mouse.speed = Math.hypot(cursor.x - mouse.x, cursor.y - mouse.y) / dt;
  Object.assign(mouse, { x: cursor.x, y: cursor.y });
  mouse.cooldown -= dt;

  const area = screen.getDisplayNearestPoint({
    x: Math.round(pet.x + SIZE / 2), y: Math.round(pet.y + SIZE / 2)
  }).workArea;
  const minX = area.x, maxX = area.x + area.width - SIZE;
  const floor = area.y + area.height - SIZE;

  if (pet.state === 'drag') {
    const c = screen.getCursorScreenPoint();
    const x = c.x - pet.grab.x, y = c.y - pet.grab.y;
    pet.vx = (x - pet.x) / dt * 0.5 + pet.vx * 0.5; // remembered for throwing
    pet.vy = (y - pet.y) / dt * 0.5 + pet.vy * 0.5;
    pet.x = x; pet.y = y;
  } else if (pet.state === 'hang') {
    pet.x = mouse.x - SIZE / 2;
    pet.y = mouse.y - 20;
    pet.time -= dt;
    // let go when tired, or when shaken off
    if (pet.time <= 0 || mouse.speed > 3000) {
      mouse.cooldown = 8;
      fall(0, 0);
    }
  } else if (pet.state === 'fall') {
    const reach = Math.hypot(mouse.x - (pet.x + SIZE / 2), mouse.y - (pet.y + 20));
    if (pet.leaping && reach < 60) return setState('hang', 2 + Math.random() * 3);
    const oldFeet = pet.y + SIZE;
    pet.vy = Math.min(pet.vy + GRAVITY * dt, 1500);
    pet.x += pet.vx * dt;
    pet.y += pet.vy * dt;
    if (pet.x < minX || pet.x > maxX) {
      pet.x = Math.max(minX, Math.min(maxX, pet.x));
      pet.vx *= -0.4;
    }
    if (pet.y < area.y) { pet.y = area.y; pet.vy = 0; }

    const centre = pet.x + SIZE / 2;
    const hit = !pet.sleepy && pet.vy > 0 && platforms.find(p =>
      centre > p.left && centre < p.right &&
      p.top - SIZE >= area.y &&
      oldFeet <= p.top && pet.y + SIZE >= p.top && visible(p, centre));
    if (hit) {
      pet.y = hit.top - SIZE;
      pet.ground = { ...hit };
      setState('idle', 1);
    } else if (pet.y >= floor) {
      pet.y = floor;
      setState('idle', 1);
    }
  } else if (pet.state === 'climb') {
    pet.y -= CLIMB * dt;
    pet.time -= dt;
    if (pet.time <= 0 || pet.y <= area.y) {
      pet.dir *= -1;
      fall(pet.dir * 250, -200); // push off the wall
    }
  } else {
    if (pet.ground) { // ride along with the window, or fall if it's gone
      const now = platforms.find(p => p.id === pet.ground.id);
      if (!now) return fall();
      pet.x += now.left - pet.ground.left;
      pet.y = now.top - SIZE;
      pet.ground = { ...now };
      const centre = pet.x + SIZE / 2;
      if (centre < now.left || centre > now.right || !visible(now, centre) || pet.y < area.y) return fall();
    } else if (pet.y < floor - 2) {
      return fall();
    } else {
      pet.y = floor;
    }

    // cursor passing by while he sits on a window: maybe jump for it
    const dx = mouse.x - (pet.x + SIZE / 2), up = pet.y - mouse.y;
    const near = Math.abs(dx) < 250 && up > -40 && up < 250;
    if (pet.ground && near && !mouse.near && mouse.speed > 100 &&
        mouse.cooldown <= 0 && brain.wantsToGrab()) {
      mouse.near = true;
      return leap();
    }
    mouse.near = near;

    if (pet.state === 'chase') {
      if (Math.abs(dx) > 30) {
        pet.dir = Math.sign(dx);
        pet.x = Math.max(minX, Math.min(maxX, pet.x + pet.dir * WALK * 2 * dt));
      } else if (near && up > 0 && mouse.cooldown <= 0) {
        return leap(); // caught up and it's just overhead
      }
    }

    if (pet.state === 'walk') {
      pet.x += pet.dir * WALK * dt;
      if (pet.sleepy && !pet.ground && (pet.x <= minX || pet.x >= maxX)) {
        pet.x = Math.max(minX, Math.min(maxX, pet.x));
        return setState('sleep', 30 + Math.random() * 60); // made it to bed
      }
      if (pet.x <= minX || pet.x >= maxX) {
        pet.x = Math.max(minX, Math.min(maxX, pet.x));
        if (!pet.ground && brain.wantsToClimb()) setState('climb', 2 + Math.random() * 6);
        else pet.dir *= -1;
      }
    }

    pet.time -= dt;
    if (pet.time <= 0 && pet.state !== 'climb') act(area);
  }
}

function act(area) {
  if (pet.state === 'sleep') pet.sleepy = false; // woke up

  const next = pet.sleepy ? { action: 'sleep' } : brain.decide();
  if (next.action === 'sleep') { // go to the nearest bottom corner first
    pet.sleepy = true;
    if (pet.ground) return fall(); // hop off the window
    pet.dir = pet.x + SIZE / 2 < area.x + area.width / 2 ? -1 : 1;
    return setState('walk', 999);
  }
  if (next.action === 'jump') {
    // Aim for a window top that is higher than us and fully on screen
    const targets = platforms.filter(p => {
      const mid = (p.left + p.right) / 2;
      return p.top < pet.y + SIZE - 20 && p.top - SIZE - 60 >= area.y &&
             mid > area.x && mid < area.x + area.width && visible(p, mid);
    });
    if (targets.length) {
      const t = targets[Math.floor(Math.random() * targets.length)];
      const rise = pet.y + SIZE - t.top + 50;
      const vy = -Math.sqrt(2 * GRAVITY * rise);
      const airTime = -vy / GRAVITY + Math.sqrt(2 * 50 / GRAVITY);
      const vx = ((t.left + t.right) / 2 - (pet.x + SIZE / 2)) / airTime;
      pet.dir = Math.sign(vx) || 1;
      return fall(vx, vy);
    }
    next.action = 'walk';
  }
  if (next.action === 'walk') pet.dir = Math.random() < 0.5 ? -1 : 1;
  setState(next.action, next.seconds);
}

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: SIZE, height: SIZE,
    transparent: true, frame: false, resizable: false, hasShadow: false,
    skipTaskbar: true, alwaysOnTop: true, focusable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') }
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.loadFile(path.join(__dirname, 'index.html'));

  ipcMain.on('drag-start', () => {
    const c = screen.getCursorScreenPoint();
    pet.sleepy = false; // picking him up wakes him
    pet.grab = { x: c.x - pet.x, y: c.y - pet.y };
    Object.assign(pet, { vx: 0, vy: 0, ground: null });
    setState('drag');
  });
  ipcMain.on('drag-end', () => {
    const clamp = v => Math.max(-1200, Math.min(1200, v));
    if (pet.state === 'drag') fall(clamp(pet.vx), clamp(pet.vy));
  });
  ipcMain.on('menu', () =>
    Menu.buildFromTemplate([{ label: 'Quit', click: () => app.quit() }]).popup({ window: win }));

  watchWindows().catch(err => console.error(err));

  setInterval(() => {
    step(1 / FPS);
    // setBounds (not setPosition) stops the window growing on scaled displays
    win.setBounds({ x: Math.round(pet.x), y: Math.round(pet.y), width: SIZE, height: SIZE });
    // while hanging, let clicks pass through him
    win.setIgnoreMouseEvents(pet.state === 'hang');
    win.webContents.send('pet', { state: pet.state, dir: pet.dir });
  }, 1000 / FPS);
});

app.on('window-all-closed', () => app.quit());
