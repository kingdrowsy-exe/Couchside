export interface HomeServices {
  plex: boolean;
  silo: boolean;
  emby: boolean;
  xtream: boolean;
}

/** Sports is the home screen once any library or IPTV login is saved. */
export function homeRoute(status: HomeServices): string {
  return status.plex || status.silo || status.emby || status.xtream ? "/sports" : "/settings";
}
