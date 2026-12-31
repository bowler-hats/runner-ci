// Screens compared before and after a pull request (shared workflow before-after.yml): the pages of the panel, of the
// clock and of the backup on a made-up organization, and the web page of the guide, started by tests/before-after-server.mjs. The names of the
// views are in French, like the panel. The panel's error pages (password to set, HTTPS wanted, expired request, creation
// refused) are not compared: the shared tool takes no answer of 400 and above.
const board = (page) => page.waitForFunction(() => document.querySelector('#verdict')?.textContent && document.querySelector('#sign .sig'));
const projects = async (page) => { await board(page); await page.click('#views [data-v="plans"]'); };
const signature = async (page) => { await board(page); await page.click('#sign .sig .open'); await page.waitForSelector('dialog[open]'); };
export default {
  title: 'runner-ci : panneau, horloge, sauvegarde et guide',
  // The two package files choose marked, which renders the guide.
  paths: ['images/clock/panel', 'images/clock/app.mjs', 'images/clock/config.mjs', 'images/backup/pages.mjs', 'images/backup/settings.mjs', 'GUIDE.md', 'docs', 'site', 'tools/site.mjs', 'package.json', 'package-lock.json'],
  prepare: 'npm ci --ignore-scripts --no-audit --no-fund', // marked, for the page of the guide
  serve: 'node tests/before-after-server.mjs',
  time: '2026-01-05T10:00:00Z', // the hour of the made-up organization (tests/panel-fake.mjs)
  views: [
    { name: 'Panneau', url: 'board', steps: board },
    { name: 'Panneau, projets', url: 'board?projects', steps: projects },
    { name: 'Panneau, fenêtre d’une signature', url: 'board?signature', element: 'dialog', steps: signature },
    { name: 'Panneau, mot de passe', url: 'password' },
    { name: 'Panneau, création de l’appli', url: 'create' },
    { name: 'Panneau, installation de l’appli', url: 'install' },
    { name: 'Panneau, première lecture', url: 'start' },
    { name: 'Horloge, création de l’appli', url: 'clock-create' },
    { name: 'Horloge, état', url: 'clock' },
    { name: 'Sauvegarde, création de l’appli', url: 'backup-create' },
    { name: 'Sauvegarde, état', url: 'backup' },
    { name: 'Guide', url: 'guide' },
  ],
};
