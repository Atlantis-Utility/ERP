/**
 * Customer logos, bundled in /public/customer-logos/<domain>.png.
 *
 * Customers are fetched live from RingLogix and have no local record, so
 * this is keyed by the RingLogix domain id, like customer_profiles.
 *
 * Each file is the logo as the customer's own website shows it, captured
 * from the site header and checked by eye (December 2026). Not fetched at
 * runtime: a logo service guesses from the domain and gets small
 * businesses wrong, and one customer's domain (toldcorporation.com) now
 * serves a gambling spam page, which nobody should see on a customer page.
 *
 * A customer missing here shows its initials. To add one, save the logo
 * as /public/customer-logos/<domain>.png and add the id below.
 */
const CUSTOMER_LOGO_DOMAINS: Record<string, string> = {
  "278870": "abcautocare.com", // ABC Auto Care
  "292332": "aegroupme.com", // AE Group Mechanical Engineers
  "290907": "agromin.com", // Agromin-Oxnard
  "291685": "agromin.com", // Agromin -Burrtec, LLC
  "291686": "agromin.com", // Agromin OC, LLC
  "294636": "agromin.com", // Agromin-Oxnard-Mountain View Lane
  "294822": "agromin.com", // Agromin-Santa Paula
  "293109": "allamericanroofing.com", // All American Roofing
  "280756": "arjayswf.com", // WPM DBA Arjays Window Fashions (site found by research, not on the profile)
  "278474": "arp-bolts.com", // Automotive Racing Products, Inc-Lemonwood (site found by research, not on the profile)
  "279406": "arp-bolts.com", // Automotive Racing Products 275 Quail CT
  "280947": "associatedtires.net", // Associated Tire
  "277215": "atlantisutility.com", // HQ Atlantis Utility Inc.
  "284184": "atlantisutility.com", // Atlantis Demo Account (our own demo account)
  "295211": "atlantisutility.com", // Atlantis Demo Company (our own demo account)
  "295223": "atlantisutility.com", // Atlantis Demo Company 1 (our own demo account)
  "295234": "atlantisutility.com", // Atlantis Demo Company3 (our own demo account)
  "277516": "bbdoitcenter.com", // B & B Do It Center
  "290099": "bcichem.com", // BC Industrial Services LLC
  "277208": "bellspowdercoating.com", // Bell Powder Coating
  "295480": "bni-vc.com", // BNI Ventura County
  "278291": "breadbasketcake.com", // Bread Basket Cake Company
  "294144": "brokawnursery.com", // Brokaw Nursery
  "278052": "californiacardiovascular.com", // California Cardiovascular
  "293993": "caloakspm.com", // California Oaks Property Management
  "277511": "camarillotravel.com", // Camarillo Travel
  "280381": "carbonhealth.com", // Carbon Health Thousand Oaks Urgent Care
  "282665": "cecventura.com", // Clark Engineering Construction
  "283514": "centuryelectronics.us", // Century Electronics (site found by research, not on the profile)
  "279617": "channelislandsflooring.com", // Channel Islands Floor Coverings
  "289850": "channelislandsflowers.com", // Channel Islands Flowers Office - Ventura
  "290589": "channelislandsflowers.com", // Channel islands Flowers Fields - Oxnard
  "289104": "cibcsd.com", // Channel Islands Beach CSD
  "288801": "cimmvc.org", // Channel Islands Maritime Museum (site found by research, not on the profile)
  "284363": "coc-aerospace.com", // COC Aerospace
  "293176": "concordconsulting.net", // Concord Consulting
  "288175": "delmarseafoods.com", // Del Mar Seafoods, Inc.
  "284815": "dominos.com", // Hishmeh Enterprises Dominos-Corporate (a Domino's franchisee)
  "290151": "dynamicflowpt.com", // Dynamic Flow Physical Therapy
  "282777": "famconpipe.com", // Famcon Pipe & Supply, Inc
  "293632": "fireflyceramics.com", // Firefly Ceramics
  "287258": "fredstireman.com", // Freds Tire Man - Ojai (site found by research, not on the profile)
  "294502": "frittsroofing.com", // Fritts Roofing and Repair (site found by research, not on the profile)
  "289871": "gabriels-house.org", // The Kingdom Center Oxnard Gabriels House
  "291854": "gearkeeper.com", // Hammerhead Industries, Inc
  "279159": "gpisinsurance.com", // George Piper Insurance Services, Inc
  "279551": "greenthumb.com", // Green Thumb International Canoga Park
  "281544": "greenthumb.com", // Green Thumb International - Ventura
  "285111": "greenthumb.com", // Green Thumb - Growing Grounds
  "289241": "greenthumb.com", // Green Thumb Nursery Santa Clarita
  "293321": "greenthumb.com", // Green Thumb Nursery San Marcos
  "294632": "greenthumb.com", // Green Thumb Lake Forest
  "293251": "hotworx.net", // Hotworx
  "284075": "ihop.com", // IHOP Ventura - 766
  "284621": "ihop.com", // IHOP Channel Islands - #3458
  "284623": "ihop.com", // IHOP Oxnard #746
  "284879": "ihop.com", // IHOP Fillmore 769
  "286457": "ihop.com", // IHOP Restaurant #758 Santa Maria
  "286458": "ihop.com", // IHOP Goleta #3754
  "290513": "islandpackers.com", // Island Packers
  "281101": "jhbiotech.com", // JH Biotech INC
  "293615": "kineticstone.com", // Kinetic Stone (site found by research, not on the profile)
  "285142": "lawestatewines.com", // Law Estate Wines
  "286235": "magnumfence.com", // Magnum Fence and Security (site found by research, not on the profile)
  "286453": "magnumfence.com", // Magnum Fence and Security, Inc
  "281321": "mailmanagerinc.com", // Mail Manager, INC (site found by research, not on the profile)
  "288696": "malibutree.com", // Tree&Landscape Malibutree.com
  "284775": "mayanhardwood.com", // Mayan Hardwood, INC (site found by research, not on the profile)
  "284202": "missionventura.com", // Mission Christian Church
  "285265": "mwb.org", // Mission Without Borders
  "294533": "npnlaw.com", // Nielsen, Peterson & Nielsen LLP
  "281213": "oceanorthopedics.com", // Ocean Orthopedic Surgery - Camarillo
  "279991": "patinawoodfloors.com", // Patina Old World Flooring (site found by research, not on the profile)
  "278275": "patriotairsystems.com", // Patriot Air Systems (site found by research, not on the profile)
  "287834": "pizzamandans.com", // Pizza Man Dans - LTE Data
  "289458": "pizzamandans.com", // Pizza Man Dan Call Center
  "290744": "pizzamandans.com", // Pizza Man Dans Santa Clara Store #23
  "290871": "pizzamandans.com", // Pizza Man Dans Oxnard 5th Store #22
  "290872": "pizzamandans.com", // Pizza Man Dans Annex Store #25
  "290873": "pizzamandans.com", // Pizza Man Dans Camarillo Store #28
  "290874": "pizzamandans.com", // Pizza Man Dans Carpinteria Store #29
  "291618": "pizzamandans.com", // Pizza Man Dans Camarillo Store 62
  "291642": "pizzamandans.com", // Pizza Man Dans Victoria Store #21
  "291643": "pizzamandans.com", // Pizza Man Dans Santa Paula Store #26
  "292297": "pizzamandans.com", // PMD 999
  "284060": "pleasantvalleycountywaterdistrict.com", // Pleasant Valley County Water District (site found by research, not on the profile)
  "277749": "roseavemed.com", // Rose Avenue Family Medical Group
  "287875": "saintaugustineacademy.com", // St. Augustine Academy
  "277514": "salzers.com", // Salzers Records (site found by research, not on the profile)
  "287930": "sbhsvta.org", // Saint Bonaventure High School
  "279993": "showscapes.net", // Showscapes-Treescapes (site found by research, not on the profile)
  "284505": "slicehouse.com", // Slice House Thousand Oaks-Margiotta
  "288443": "slicehouse.com", // Slice House Simi Valley-Margiotta
  "289238": "slicehouse.com", // Slice House Walnut Creek
  "289271": "slicehouse.com", // Slice House Burbank
  "290916": "slicehouse.com", // Slice House Santa Clarita
  "291128": "slicehouse.com", // CALI PIZZA LLC DBA Slice House Palmdale
  "292541": "slicehouse.com", // Slice House City Walk -Margiotta
  "293929": "slicehouse.com", // Slice House Porter Ranch
  "284701": "snapperjackstacoshack.com", // Snapper Jacks Taco Shack - Ventura
  "284958": "snapperjackstacoshack.com", // Snapper Jacks Taco Shack - Camarillo
  "284959": "snapperjackstacoshack.com", // Snapper Jacks Taco Shack-Downtown Ventura
  "290713": "specialty-marine.com", // Specialty Marine
  "288025": "spectrumprops.com", // Spectrum Property Services
  "277210": "stevensons.com", // Tri County Restaurant Supply Stevensons
  "288515": "sunsetdentalventura.com", // Sunset Dental
  "282862": "tarcotools.com", // Tarco Industries Inc
  "283871": "thebenchwarmerventura.com", // Bench Warmer
  "287146": "thegreekventura.com", // The Greek Mediterranean Steak & Seafood
  "289787": "therivercommunity.org", // The River Community Church Ventura, Inc
  "288447": "thewharfonline.com", // The Wharf (site found by research, not on the profile)
  "288353": "ulcs.com", // Ultralight Camera Solutions
  "284721": "unitedwater.org", // United Water Conservation District
  "291834": "upipanels.com", // PJLCM444LLC DBA UPI Panels
  "289408": "vacumed.com", // Vacumetrics, Inc
  "292226": "vcsantacruzmarket.com", // Santa Cruz Market (site found by research, not on the profile)
  "292992": "venturacountychristian.com", // Ventura County Christian School
  "284471": "venturarental.com", // Ventura Rentals, INC
  "281668": "venturawellspring.com", // Wellspring Family Medical Group
  "289377": "venturayachtclub.org", // Ventura Yacht Club
  "277387": "vtb-cpas.com", // Vance, Thrift & Biller
  "289784": "wcsd1.com", // West Coast Sash & Door
  "285177": "westcoast-air.com", // West Coast Air Conditioning - GMH Inc (site found by research, not on the profile)
  "277351": "wvcba.org", // West Ventura County Business Alliance
  "281357": "yolandasmexicancafe.com", // Yolanda's Mexican Cafe - Camarillo
  "281358": "yolandasmexicancafe.com", // Yolanda's Mexican Cafe - Oxnard
  "281359": "yolandasmexicancafe.com", // Yolanda's Mexican Cafe Corporate Office
  "283893": "yolandasmexicancafe.com", // Yolanda's Mexican Cafe - Ventura
  "287635": "yolandasmexicancafe.com", // Yolanda's Mexican Cafe - Simi Valley
};

/**
 * The domains that also have a square mark in /public/customer-logos/marks:
 * the icon the site uses for browser tabs and home screens, or the logo
 * itself where that was already about square. Padded onto its own
 * background, 128px. A wide wordmark has none on purpose: shrunk into a
 * 36px square it stops being readable, and initials read better.
 */
const DOMAINS_WITH_MARK = new Set<string>([
  "abcautocare.com",
  "aegroupme.com",
  "agromin.com",
  "arjayswf.com",
  "atlantisutility.com",
  "bbdoitcenter.com",
  "bcichem.com",
  "bni-vc.com",
  "breadbasketcake.com",
  "brokawnursery.com",
  "caloakspm.com",
  "carbonhealth.com",
  "cecventura.com",
  "centuryelectronics.us",
  "channelislandsflowers.com",
  "cimmvc.org",
  "coc-aerospace.com",
  "concordconsulting.net",
  "dominos.com",
  "dynamicflowpt.com",
  "famconpipe.com",
  "gabriels-house.org",
  "gearkeeper.com",
  "gpisinsurance.com",
  "greenthumb.com",
  "hotworx.net",
  "ihop.com",
  "islandpackers.com",
  "lawestatewines.com",
  "magnumfence.com",
  "mailmanagerinc.com",
  "malibutree.com",
  "mayanhardwood.com",
  "missionventura.com",
  "mwb.org",
  "npnlaw.com",
  "patinawoodfloors.com",
  "patriotairsystems.com",
  "pizzamandans.com",
  "roseavemed.com",
  "salzers.com",
  "sbhsvta.org",
  "slicehouse.com",
  "snapperjackstacoshack.com",
  "specialty-marine.com",
  "stevensons.com",
  "sunsetdentalventura.com",
  "tarcotools.com",
  "thebenchwarmerventura.com",
  "therivercommunity.org",
  "ulcs.com",
  "unitedwater.org",
  "upipanels.com",
  "vcsantacruzmarket.com",
  "venturacountychristian.com",
  "venturarental.com",
  "venturayachtclub.org",
  "wcsd1.com",
  "westcoast-air.com",
  "yolandasmexicancafe.com",
]);

/** The full logo, for somewhere it has room: the customer's own page. */
export function customerLogoSrc(customerId: string): string | undefined {
  const domain = CUSTOMER_LOGO_DOMAINS[customerId];
  return domain ? `/customer-logos/${domain}.png` : undefined;
}

/** The square mark, for a row in a list, or undefined for initials. */
export function customerMarkSrc(customerId: string): string | undefined {
  const domain = CUSTOMER_LOGO_DOMAINS[customerId];
  return domain && DOMAINS_WITH_MARK.has(domain) ? `/customer-logos/marks/${domain}.png` : undefined;
}
