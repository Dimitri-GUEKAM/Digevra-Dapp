import { Routes } from '@angular/router';
import { CryptoAssetPageComponent } from './multichain/components/crypto-asset-page.component';
import { RouterPlaceholderComponent } from './multichain/components/router-placeholder.component';

export const routes: Routes = [
  { path: '', component: RouterPlaceholderComponent, pathMatch: 'full' },
  { path: 'activity', component: RouterPlaceholderComponent },
  { path: 'settings', component: RouterPlaceholderComponent },
  { path: 'nft', component: RouterPlaceholderComponent },
  {
    path: 'asset/:network/:assetId',
    component: CryptoAssetPageComponent
  },
  { path: '**', component: RouterPlaceholderComponent }
];
