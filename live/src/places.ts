// Places people ride to and from: neighborhoods, landmarks and the like,
// each at a real stop. Mixed with reasons, they make the walkers' made-up
// trips ("from Downtown Brooklyn, going to the Met").

export type PlaceKind =
  'friend' | 'home' | 'work' | 'museum' | 'park' | 'food' | 'show' | 'sport' | 'shop' | 'school';

export interface Place {
  name: string;
  kind: PlaceKind;
  /** The stop's name as the map has it, and a line that stops there. */
  stop: string;
  line: string;
}

export const PLACES: Place[] = [
  // Neighborhoods: where trips start, and where people go home to.
  { name: 'Downtown Brooklyn', kind: 'home', stop: 'Jay St-MetroTech', line: 'F' },
  { name: 'Downtown Brooklyn', kind: 'home', stop: 'Borough Hall', line: '4' },
  { name: 'Park Slope', kind: 'home', stop: '7 Av', line: 'F' },
  { name: 'Williamsburg', kind: 'home', stop: 'Bedford Av', line: 'L' },
  { name: 'Bushwick', kind: 'home', stop: 'Morgan Av', line: 'L' },
  { name: 'Crown Heights', kind: 'home', stop: 'Nostrand Av', line: '3' },
  { name: 'Bed-Stuy', kind: 'home', stop: 'Bedford-Nostrand Avs', line: 'G' },
  { name: 'Carroll Gardens', kind: 'home', stop: 'Carroll St', line: 'F' },
  { name: 'Flatbush', kind: 'home', stop: 'Church Av', line: 'B' },
  { name: 'Bay Ridge', kind: 'home', stop: 'Bay Ridge-95 St', line: 'R' },
  { name: 'Astoria', kind: 'home', stop: 'Astoria-Ditmars Blvd', line: 'N' },
  { name: 'Long Island City', kind: 'home', stop: 'Court Sq', line: '7' },
  { name: 'Jackson Heights', kind: 'home', stop: 'Jackson Hts-Roosevelt Av', line: 'E' },
  { name: 'Forest Hills', kind: 'home', stop: 'Forest Hills-71 Av', line: 'E' },
  { name: 'Flushing', kind: 'home', stop: 'Flushing-Main St', line: '7' },
  { name: 'Jamaica', kind: 'home', stop: 'Jamaica Center-York College', line: 'E' },
  { name: 'Harlem', kind: 'home', stop: '125 St', line: '2' },
  { name: 'Washington Heights', kind: 'home', stop: '168 St', line: 'A' },
  { name: 'Inwood', kind: 'home', stop: 'Inwood-207 St', line: 'A' },
  { name: 'the Upper West Side', kind: 'home', stop: '79 St', line: '1' },
  { name: 'the Upper East Side', kind: 'home', stop: '86 St', line: 'Q' },
  { name: 'the East Village', kind: 'home', stop: '1 Av', line: 'L' },
  { name: 'the Lower East Side', kind: 'home', stop: 'Delancey St-Essex St', line: 'F' },
  { name: 'the South Bronx', kind: 'home', stop: '3 Av-149 St', line: '2' },
  { name: 'Fordham', kind: 'home', stop: 'Fordham Rd', line: 'D' },
  { name: 'Parkchester', kind: 'home', stop: 'Parkchester', line: '6' },
  // Work.
  { name: 'Midtown', kind: 'work', stop: '47-50 Sts-Rockefeller Ctr', line: 'F' },
  { name: 'Midtown', kind: 'work', stop: 'Grand Central-42 St', line: '4' },
  { name: 'the Financial District', kind: 'work', stop: 'Wall St', line: '2' },
  { name: 'the Financial District', kind: 'work', stop: 'Fulton St', line: 'A' },
  { name: 'Hudson Yards', kind: 'work', stop: '34 St-Hudson Yards', line: '7' },
  { name: 'Flatiron', kind: 'work', stop: '23 St', line: 'R' },
  { name: 'MetroTech', kind: 'work', stop: 'Jay St-MetroTech', line: 'A' },
  { name: 'Long Island City', kind: 'work', stop: 'Court Sq-23 St', line: 'E' },
  // Museums and sights.
  { name: 'the Met', kind: 'museum', stop: '86 St', line: '6' },
  {
    name: 'the Natural History Museum',
    kind: 'museum',
    stop: '81 St-Museum of Natural History',
    line: 'C',
  },
  { name: 'MoMA', kind: 'museum', stop: '5 Av/53 St', line: 'E' },
  { name: 'the Brooklyn Museum', kind: 'museum', stop: 'Eastern Pkwy-Brooklyn Museum', line: '2' },
  { name: 'the Guggenheim', kind: 'museum', stop: '86 St', line: '4' },
  { name: 'the 9/11 Memorial', kind: 'museum', stop: 'World Trade Center', line: 'E' },
  { name: 'the Whitney', kind: 'museum', stop: '14 St', line: 'A' },
  // Parks and the water.
  { name: 'Central Park', kind: 'park', stop: '59 St-Columbus Circle', line: 'A' },
  { name: 'Prospect Park', kind: 'park', stop: 'Prospect Park', line: 'Q' },
  { name: 'the Botanic Garden', kind: 'park', stop: 'Botanic Garden', line: 'S' },
  { name: 'Coney Island', kind: 'park', stop: 'Coney Island-Stillwell Av', line: 'F' },
  { name: 'Rockaway Beach', kind: 'park', stop: 'Rockaway Park-Beach 116 St', line: 'A' },
  { name: 'Brooklyn Bridge Park', kind: 'park', stop: 'High St', line: 'A' },
  { name: 'Flushing Meadows', kind: 'park', stop: 'Mets-Willets Point', line: '7' },
  { name: 'the Staten Island Ferry', kind: 'park', stop: 'South Ferry', line: '1' },
  // Food, shows, games, shops, school.
  { name: 'Chinatown', kind: 'food', stop: 'Canal St', line: 'N' },
  { name: 'Little Italy', kind: 'food', stop: 'Spring St', line: '6' },
  { name: 'Smorgasburg', kind: 'food', stop: 'Bedford Av', line: 'L' },
  { name: 'Arthur Avenue', kind: 'food', stop: 'Fordham Rd', line: 'B' },
  { name: 'a show on Broadway', kind: 'show', stop: 'Times Sq-42 St', line: '1' },
  { name: 'Lincoln Center', kind: 'show', stop: '66 St-Lincoln Center', line: '1' },
  { name: 'Barclays Center', kind: 'sport', stop: 'Atlantic Av-Barclays Ctr', line: '2' },
  { name: 'Yankee Stadium', kind: 'sport', stop: '161 St-Yankee Stadium', line: '4' },
  { name: 'Citi Field', kind: 'sport', stop: 'Mets-Willets Point', line: '7' },
  { name: 'Madison Square Garden', kind: 'sport', stop: '34 St-Penn Station', line: '1' },
  { name: 'SoHo', kind: 'shop', stop: 'Prince St', line: 'R' },
  { name: 'Union Square', kind: 'shop', stop: '14 St-Union Sq', line: 'L' },
  { name: 'Herald Square', kind: 'shop', stop: '34 St-Herald Sq', line: 'N' },
  { name: 'Columbia', kind: 'school', stop: '116 St-Columbia University', line: '1' },
  { name: 'NYU', kind: 'school', stop: '8 St-NYU', line: 'R' },
  { name: 'Brooklyn College', kind: 'school', stop: 'Flatbush Av-Brooklyn College', line: '2' },
  { name: 'Baruch', kind: 'school', stop: '23 St-Baruch College', line: '6' },
];

const REASONS: Record<PlaceKind, string[]> = {
  friend: ['Visiting {place}', 'Having dinner with {place}'],
  home: ['Going home to {place}', 'Heading back to {place}', 'Visiting family in {place}'],
  work: [
    'Heading to work in {place}',
    'Off to a meeting in {place}',
    'Starting a shift in {place}',
  ],
  museum: ['Going to {place}', 'Seeing a new show at {place}', 'Taking a friend to {place}'],
  park: ['Spending the afternoon at {place}', 'Going for a walk in {place}', 'Off to {place}'],
  food: [
    'Getting dinner in {place}',
    'Meeting a friend for lunch in {place}',
    'Getting dumplings in {place}',
  ],
  show: ['Catching {place}', 'Going to {place}'],
  sport: ['Going to a game at {place}', 'Off to {place}'],
  shop: ['Shopping in {place}', 'Picking up a gift in {place}'],
  school: ['Going to class at {place}', 'Studying at {place}'],
};

/** A reason to go to `place`, picked by `pick` (0 to 1). */
export function reasonFor(place: Place, pick: number): string {
  const list = REASONS[place.kind];
  const text = list[Math.floor(pick * list.length) % list.length] ?? 'Going to {place}';
  return text.replace('{place}', place.name);
}
