import { Routes } from '@angular/router';
import { guestGuard } from './core/auth/guest-guard';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () => import('./pages/canvas-page/canvas-page').then((m) => m.CanvasPage),
  },
  {
    path: 'login',
    canActivate: [guestGuard],
    loadComponent: () => import('./pages/login/login').then((m) => m.Login),
  },
  {
    path: 'register',
    canActivate: [guestGuard],
    loadComponent: () => import('./pages/register/register').then((m) => m.Register),
  },
  {
    path: 'zones',
    loadComponent: () => import('./pages/zones-history/zones-history').then((m) => m.ZonesHistory),
  },
  {
    path: 'market',
    loadComponent: () => import('./pages/market-page/market-page').then((m) => m.MarketPage),
  },
  {
    path: 'replay',
    loadComponent: () => import('./pages/replay-page/replay-page').then((m) => m.ReplayPage),
  },
  {
    path: 'stats',
    loadComponent: () => import('./pages/stats-page/stats-page').then((m) => m.StatsPage),
  },
  { path: '**', redirectTo: '' },
];
