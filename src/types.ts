export type Session = {
  serverUrl: string;
  accessToken: string;
  refreshToken?: string;
  profileId?: string;
  profileToken?: string;
  profileAvatar?: string;
  profileMetadataLoaded?: boolean;
  /** A child's profile (#450); absent until the profile list has been read since the profile was chosen. */
  profileIsChild?: boolean;
  /** The profile this account had open before it was closed for a new choice (#550): "Who's watching?" marks it. */
  lastProfileId?: string;
  userId: string;
  username: string;
  /** A phone profile's borrowed sign-in (#156): memory only, refreshed in its own lane. */
  temporary?: TemporaryLane;
};

/**
 * The tokens of a borrowed sign-in, shared by every copy of its Session. It never reaches the
 * server registry or storage; `onRefused` ends it when the server refuses a refresh.
 */
export type TemporaryLane = {
  accessToken: string;
  refreshToken: string;
  ended: boolean;
  onRefused(): void;
};

/** One external rating as a title page shows it (the server's CatalogRating): "IMDb" and "8.5". */
export type DisplayRating = { source: string; name: string; display: string };

/** One later episode of a multi-episode file (#261): its own number, title and description. */
export type SpannedEpisode = { Id: string; IndexNumber: number; Name: string; Overview?: string };

export type SiloItem = {
  Id: string;
  Name: string;
  Type?: string;
  SeriesName?: string;
  SeriesId?: string;
  SeasonName?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  /** The last episode a multi-episode file plays (S12E15-E16 gives 16); absent for one episode (#261). */
  IndexNumberEnd?: number;
  /** The later episodes that file plays, listed here instead of as rows of their own (#261). */
  SpannedEpisodes?: SpannedEpisode[];
  ProductionYear?: number;
  /** A series' airing state as the server spells it ("returning", "ended", "cancelled"), and the date it last aired (#555). */
  ShowStatus?: string;
  LastAirDate?: string;
  DateAdded?: string;
  ReleaseDate?: string;
  AirDate?: string;
  /** A series' broadcast time (HH:MM) and its network's IANA time zone, on item detail (#455). */
  AirTime?: string;
  AirTimezone?: string;
  /** The next airing the server announces for the title, where it sends one (#455). */
  UpcomingEvent?: { AirDate: string; AirTime?: string };
  /** "air_date" when the series labels its episodes by air date (#231); see core/episodeLabel. */
  EpisodeLabels?: string;
  /** The library the title is being viewed in (#230): set by library pages and by Home rows the
   *  server ties to one library, and sent with the title's reads so the server can list only that
   *  library's versions (`catalog.scope_versions_to_library`). */
  LibraryId?: string;
  SeasonCount?: number;
  /** On a season: Specials, and the profile's episodes watched and in progress there (#474). */
  IsSpecials?: boolean;
  SeasonProgress?: { watched: number; inProgress: number };
  /** On a series' own detail or a season: the episode Silo would play, with its season (core/lastWatched).
   *  Never from a card, where it can be the episode the row is about. */
  PlayTarget?: { id: string; season?: number };
  EpisodeCount?: number;
  Resolution?: string;
  Author?: string;
  Narrator?: string;
  Publisher?: string;
  AudiobookDurationSeconds?: number;
  AudiobookAuthorNames?: string;
  AudiobookNarratorNames?: string;
  /** An audiobook page's rows (#305), from the title read's `audiobook` extension. */
  AudiobookSeriesName?: string;
  /** A card's caption when the row sets its own (an audiobook's series position or narrators). */
  CardCaption?: string;
  AudiobookSeriesItems?: SiloItem[];
  AudiobookNarrations?: SiloItem[];
  AudiobookAlsoByAuthor?: SiloItem[];
  AudiobookSimilar?: SiloItem[];
  Overview?: string;
  /** The viewer's language the overview is still missing; a translation can be asked for (metadata AI). */
  PendingTranslationLanguage?: string;
  /** Fields the server machine-translated, such as "overview". */
  MachineTranslatedFields?: string[];
  Genres?: string[];
  ContentRating?: string;
  /** Suggested minimum viewer age from an advisory service, and which one (#334). */
  AdvisoryAge?: number;
  AdvisorySource?: string;
  /** The external ratings the server chose and formatted for a title page; undefined from an older server. */
  Ratings?: DisplayRating[];
  ImdbRating?: number;
  TmdbRating?: number;
  RuntimeMinutes?: number;
  RunTimeTicks?: number;
  ImageTags?: Record<string, string>;
  BackdropImageTags?: string[];
  PosterUrl?: string;
  BackdropUrl?: string;
  /** Smaller backdrop for wide rail cards (the hero keeps BackdropUrl). */
  CardBackdropUrl?: string;
  PosterThumbhash?: string;
  BackdropThumbhash?: string;
  PosterIsEpisodeStill?: boolean;
  BackdropIsEpisodeStill?: boolean;
  LogoUrl?: string;
  /** A card for a collection on a row of collections (#170), not a title. */
  CollectionCard?: { source: "library" | "user"; libraryId?: number; itemCount: number };
  /** The profile's own rating, 1 to 10 (#180); undefined when unrated. */
  UserRating?: number;
  /** When the profile last played it, on a card in progress: what a removal from Continue Watching names (#440). */
  ProgressUpdatedAt?: string;
  /** Marked Not interested (#179); undefined where the server doesn't say. */
  NotInterested?: boolean;
  /** A card for a movie box set (#171), not a title. */
  BoxSet?: { id: string; libraryId: string; movieCount: number; playedCount: number };
  /** Badge data a poster can show (#175); ratings, year and runtime come from the fields above. */
  Overlay?: Omit<import("./core/cardOverlays").OverlayData, "ratingImdb" | "ratingTmdb" | "contentRating" | "year" | "runtime">;
  UserData?: {
    Played?: boolean;
    PlaybackPositionTicks?: number;
    PlayedPercentage?: number;
    IsFavorite?: boolean;
    InWatchlist?: boolean;
  };
};

/** How a card's title is opened: its page, or `play` to start it at once, as its page's Play would (#439). */
export type OpenOptions = { play?: boolean; /** The card, when it is in a row. */ place?: RowPlace };
/** A card in a row on a title's page, to return to (navigation/rowReturn). */
export type RowPlace = { railId: string; id: string; index: number };
export type OpenItem = (item: SiloItem, options?: OpenOptions) => void;

export type ItemsResponse = {
  Items: SiloItem[];
  TotalRecordCount?: number;
};

export type HomeRail = {
  id: string;
  title: string;
  featured?: boolean;
  /** The server's kind of row, such as "continue_watching"; absent on rows Hopper makes itself. */
  sectionType?: string;
  /** Server section id; with `libraryId` it addresses the row's full page. */
  sectionId?: string;
  /** Owning library for library rows; null for Home rows. */
  libraryId?: number | null;
  /** The one library a Home row's filter names (#230): its cards open as viewed in that library. */
  cardLibraryId?: string;
  items: SiloItem[];
};

export type SiloCalendarItem = {
  contentId: string;
  type: string;
  title: string;
  episodeTitle?: string;
  seriesId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  airDate: string;
  airTime?: string;
  localAirDate: string;
  posterUrl?: string;
  posterThumbhash?: string;
  watched: boolean;
  badges: string[];
};

export type SiloCalendarDay = {
  date: string;
  items: SiloCalendarItem[];
};

export type SiloRequestResult = {
  mediaType: string;
  tmdbId: number;
  title: string;
  year?: number;
  overview: string;
  posterPath?: string;
  backdropPath?: string;
  availability: string;
  libraryContentId?: string;
  requestable: boolean;
  reason: string;
  requestId?: string;
  following: boolean;
};

export type SiloMediaRequest = {
  id: string;
  mediaType: string;
  tmdbId: number;
  title: string;
  year?: number;
  status: string;
  outcome: string;
  state?: string;
  createdAt: string;
  /** Failed and delivered nothing: the requester may remove it (#172). */
  removable?: boolean;
};

/** A movie box set (#171, silo-server #2784): a TMDB collection's movies in one library, in release order. */
export type SiloBoxSet = {
  id: string;
  libraryId: string;
  title: string;
  overview?: string;
  posterUrl?: string;
  posterThumbhash?: string;
  backdropUrl?: string;
  movieCount: number;
  playedCount: number;
  firstYear?: number;
  lastYear?: number;
  items: SiloItem[];
};

export type SiloLibrary = {
  id: number;
  name: string;
  type: string;
};

export type SiloProfile = {
  id: string;
  name: string;
  avatarEmoji?: string;
  avatarUrl?: string;
  hasPin: boolean;
  isPrimary: boolean;
  isChild: boolean;
};

export type SiloCollection = {
  id: string;
  name: string;
  itemCount?: number;
  posterUrl?: string;
  posterThumbhash?: string;
  kind: "regular" | "user_collection";
  groupName?: string;
};

/**
 * One account saved on a server (#181). `id` is made on the TV; the server's `userId` only
 * spots a second sign-in as the same user, which refreshes this account instead of adding one.
 * No `session` means the sign-in has ended (refused or unreadable): the account stays, to sign
 * in again.
 */
export type Account = {
  id: string;
  userId: string;
  username: string;
  lastUsedAt: number;
  session?: Session;
};

export type ServerEntry = {
  id: string;
  name: string;
  url: string;
  lastUsedAt: number;
  accounts: Account[];
  activeAccountId?: string;
  /** The active account's session, if it has one. Read only: the registry writes `accounts`. */
  session?: Session;
};
