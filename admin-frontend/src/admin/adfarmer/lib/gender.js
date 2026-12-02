/* ==========================================================================
   MALE OR FEMALE, READ OFF A LEAD'S NAME

   The leads sheet carries a name and nothing else about the person, and the
   question the account keeps asking — are the Male sets reaching men, and
   who actually pays — needs a gender. Meta knows it for its own spend
   breakdown; for a paid lead the name is all there is.

   So this is a GUESS, and everything built on it is a total, never a label on
   a person. It is careful in the only way a guess can be: it says Unisex for
   a name that is honestly either (Kiran, Sathya, Manpreet), Unknown for one it
   does not recognise or that is only initials, and it never promotes a hunch
   into a verdict to make those buckets smaller.

   WHAT IT READS, STRONGEST FIRST

     1. a name corrected by hand on the Results page      — always wins
     2. a title: Mr, Shri, Thiru / Mrs, Ms, Smt, Kumari   — the person said so
     3. the given name, from the lists below              — Kavitha, Murugan
     4. a word that marks it: Devi, Bai, Begum, Kaur /
        Kumar, Bhai                                       — "Kiran Kumar"
     5. how the given name ends: -itha, -lakshmi, -ammal /
        -esh, -kumar, -an                                 — Sunitha, Saravanan

   The given name is the first word of three letters or more, so "K. Ramesh"
   is read as Ramesh rather than as K. A Unisex given name still listens to a
   marker — Kiran Kumar is a man, Kiran Bai a woman — and to nothing weaker.
   ========================================================================== */

export const GENDERS = ["male", "female", "unisex", "unknown"];

export const GENDER_LABELS = {
  male: "Male",
  female: "Female",
  unisex: "Unisex",
  unknown: "Unknown",
};

/* Read only as the FIRST word, where a title sits. "Sri" and "Shree" are set
   aside without a gender: they open men's names (Sri Ram) and are the first
   half of women's (Sri Devi, Shree Lakshmi). */
const TITLES = {
  mr: "male",
  shri: "male",
  sri: null,
  shree: null,
  thiru: "male",
  thiruvalar: "male",
  master: "male",
  mrs: "female",
  ms: "female",
  miss: "female",
  smt: "female",
  shrimati: "female",
  srimathi: "female",
  thirumathi: "female",
  kumari: "female",
  kum: "female",
  mx: null,
  dr: null,
  er: null,
  adv: null,
  prof: null,
  capt: null,
  col: null,
};

const words = (list) => list.trim().split(/\s+/);

/* Common given names across the account's audience — Tamil first, because
   most of the leads are, then the rest of the south, the north, Muslim and
   Christian names. A name belongs to exactly one list; the tests hold that. */
const MALE = words(`
  aadhi aakash abdul abhay abhijit abhilash abhinav abhishek abu adithya aditya adil afzal ahamed ahmad ahmed ajay ajayan
  ajith ajmal akash akbar akhil akshay alagar alagesan ali alok aman amar amarnath ambrose amir amit amjad amrit anand
  anbalagan anbu anil anish anjaneyulu ankit ankur anoop ansar anthony antony anup anwar appu arasu aravind arif arivu
  arjun arnab arockiam arul arumugam arun arvind asad asgar ashfaq ashok ashraf ashwin asif aslam atul ayub azar azhar
  babu badri bala balaji balakrishnan balan balasubramanian balu basavaraj basha bashir benny bharath bhaskar bhupendra
  bijoy biju bilal biswajit chandran chandru chandrasekar chetan chinnasamy chiranjeevi christopher daniel
  darshan david dayalan debashish deepak dev devaraj dhanasekar dhanush dharmaraj dheeraj dhruv dilip dinakar dinesh
  durai duraisamy edwin elango elumalai eswaran faisal faizal faiz farhan farooq farook feroz francis gafoor ganapathy
  ganesan ganesh gautam gautham george girish gnanam gobi gokul gopal gopi gopinath govind govindaraj gowtham gunasekaran
  gurunathan habib hameed hamid hanif hari haridas harish haroon harsha hassan hemant hussain ibrahim ilango ilayaraja
  imran inbaraj indranil irfan ishaq ismail iyappan jabbar jacob jafar jagadeesh jagan jagdish jahir jaikumar jalal
  james jameel jamal javed jayakumar jayaprakash jayaraj jayaraman jeevan jegan jeyakumar jithin jitendra jobin john
  johnson jomon joseph kabir kalaiarasan kaliappan kaliyamoorthy kamal kamalakannan kandasamy kannan karim karthi
  karthik karthikeyan karuppasamy karuppaiah kasim kathir kathiravan kathirvel kavin kesavan khaleel khalid kishan
  kishore krishna krishnamoorthy krishnan kumar kumaran kumaresan kumaravel kuldeep lakshman lakshmanan lalit lenin
  lingam logan lokesh madhan madhav madhavan magesh mahadev mahalingam mahendran mahesh majeed manavalan manikandan
  manimaran manish manoj manohar maran marimuthu martin mathew mayank michael mohamed mohammad mohammed mohan mohd mohit
  mubarak muhammad mujeeb mukesh mukund munusamy murali murugan murugesan musthafa mustafa muthu muthukumar muthuraman
  nadeem nagaraj nagarajan nandha nandakumar naresh narayanan narendra nasar naseer naveen nawaz nazeer nazir neeraj
  nikhil nirmal nithin nitin noorul om palani palanisamy pandi pandian pankaj parthiban partha pasupathi paul pawan
  periyasamy perumal peter pitchai ponnusamy prabakaran prabhakaran prabhu pradeep pradip prakash pranav prasad prashant
  prathap praveen premkumar pugazh rafi rafiq raghav raghu raghunathan rahim rahman rahul raja rajagopal rajan rajaram
  rajasekar rajendran rajesh rajeev rajiv rajkumar raju rakesh ram raman ramanathan ramasamy ramesh ramkumar ramu ranjan
  ranjit ranjith rashid ratan ravi ravichandran raviraj raza razak riyas riyaz robert rohan rohit rupesh sachin sadiq
  sahul saif sajan sajid sajith salim salman sameer samuel sandeep sanjay sanjeev sankar santhosh santosh saravanan saran
  sarath sathish satish saurabh sebastian sekar selvakumar selvam selvaraj senthil senthilkumar sethu shafi shafeeq shahid
  shahul shaji shameer shankar sharif shekar sheik sheikh shibu shiva shivaraj shyam siddharth siraj siva sivakumar
  sivaraman solomon somasundaram somu soundar sourav sreejith sreekumar sridhar srinivas srinivasan sriram stalin stephen
  subash subbiah subhash subramani subramanian sudhakar sudheer sudhir sugumar sujith sulaiman sundar sundaram sunil
  suraj surendran suresh surya syed tamilarasan tapas tarun thangaraj thangavel thirumal thirumalai thiyagarajan thomas
  tushar uday udhaya umar umesh unni vadivel varadharajan varun vasanth vasu vasudevan velayutham velmurugan velu
  venkat venkatesan venkatesh vetri vetrivel vignesh vijay vijayakumar vijayan vikas vikram vimal vinay vinod vinoth
  vipin vishal vishnu vivek xavier yakub yash yogesh yogi yusuf yuvaraj zahir zakir zubair
  akhtar albin alagappan annamalai anbarasu appadurai ayyanar ayyappan balram chinnaraj chockalingam dhinesh esakkimuthu
  guru hemanth ilangovan iqbal jawahar jayanth kaarthik kalimuthu kaliyaperumal kannaiah karthick karuppan kishor kunal
  manu meyyappan mohanlal mookan muniyandi nachimuthu narayana nataraja natarajan nishanth palaniappan pandurangan
  periyannan prasanth prasath prashanth raj ramalingam ramana ramar rengan rengasamy robin sanmugam sarwar
  satyanarayana sengottuvel shanmugam shanmuganathan sivaguru sivalingam srikanth srini subbu sudalai sumanth
  sundaresan suriya thambi thambidurai thanikachalam thangaraja thirupathi vairavan veerappan velan victor
`);

const FEMALE = words(`
  aarthi aarti abinaya aishwarya aisha akila alamelu amala ambika amina amritha amudha anandhi anitha anita anjali anju
  anuradha anusha aparna archana aruna arunadevi asha ashwini aswini ayesha banu bhagyalakshmi bharathy bhavani bhavya
  bhuvana bhuvaneswari bindhu bindu chellam chithra chitra daisy deepa deepika deepti devaki devi dhanalakshmi
  dhanam dharani dhivya divya durga fathima fatima farzana gayathri gayatri geetha geeta girija gomathi gowri haseena
  heena hema hemalatha indira indhu indu jamuna janaki jancy jasmine jayalakshmi jayanthi jennifer jenifer jeyanthi
  jisha jothi jyothi jyoti kajal kalaivani kalaiselvi kalyani kamala kamatchi kanaga kanimozhi karpagam karthika kasthuri
  kaveri kavitha kavita kavya keerthana kiruthika kokila kousalya kowsalya krithika kumudha lakshmi lalitha lata latha
  lavanya leela lissy madhavi madhuri mahalakshmi mala malar malarvizhi malathi mallika mamta mangai mangalam manimegalai
  manisha manjula mary meena meenakshi meera mehrunnisa mini monika mounika mumtaz muthulakshmi nagammal nalini nandhini
  nandini nasreen neela neha nidhi nirmala nisha nithya noorjahan padma padmavathi pallavi parvathi pavithra poongodi
  poonam poornima pooja prema premalatha preethi preeti priya priyadharshini priyanka puja pushpa radha radhika rajalakshmi
  rajathi rajeswari rajeshwari ramya rani ranjani ranjitha rashmi reena rekha remya renuka reshma revathi rizwana rose
  rosy rukmani ruksana rupa sabeena sabina sadhana saira sakunthala salma sameena sangeetha sangita santhi saranya sarala
  saraswathi sarita saroja sasikala savitha savithri seema seetha selvi shabana shahana shakila shalini shanthi shanti
  sharmila sheela sheeba shilpa shobana shobha shruthi shruti shwetha shweta sindhu sirisha sita sneha sonia soumya sowmya
  sreeja sridevi srilatha stella subbulakshmi sudha suganthi suganya sujatha sulochana sultana suma sumathi sumitra
  sundari sunitha sunita susila swapna swarna swathi swati tabassum tamilselvi tara thamarai thenmozhi uma usha
  vaishnavi valarmathi valli vanaja vandana vani vanitha varalakshmi varsha vasanthi vasuki veena vidhya vidya vijaya
  vijayalakshmi vimala vinitha yamuna yashoda yasmin yasmeen zainab zareena zubaida
  aarthy abirami akshara akshaya amutha anbarasi anu anusuya bhagya chandrika chaya dakshayani deepali dhanya dharshini
  farhana ganga gowsalya gulnar gunavathi harini harshini indhumathi iniya janani jaya jeevitha kalaiarasi kalpana
  kamakshi kanaka kanchana kanmani kaviya kavipriya keerthika krishnaveni kumutha kuzhali lakshana lakshmipriya
  logeswari mamatha mangayarkarasi maya meenambal mitali mohana muthumari nagalakshmi narmada nila nilofar nivedha
  pandiselvi papathi parimala payal ponnarasi ponni poonguzhali poovizhi priyadarshini pushpavalli rachana rajakumari
  ranjini rehana rohini rukmini rupali sabrina saradha sarojini sasirekha shirin sivagami sivakami sivani sivaranjani
  sonal sonali subbammal sudhamathi sulochana sumana suseela swetha tamilarasi thamaraiselvi thilaga thilagavathi
  umamaheswari vadivukkarasi vaishali vandhana vasantha vennila visalakshi yazhini yogeswari nasrin neeraja dheeraja
  sumithra
`);

// Honestly either, and left that way unless a title or a marker settles it.
const UNISEX = words(`
  amandeep baby baljit balwinder bharathi chandra chinna gagandeep gurmeet gurpreet harpreet jaspreet jaswinder jeeva kalai
  kanchan keerthi kiran komal kulwinder kutty madhu mahi mani manju manpreet navdeep neelam noor parveen prabha prasanna
  raji rama ratna rathna sakthi sasi sathya sathiya shakti shameem simran sonam sonu sukhwinder suman sunny tamil thangam
  viji bhanu binu chella esakki jinu ponnu rajamani sinu thangamani tinu
`);

const NAMES = new Map([
  ...MALE.map((n) => [n, "male"]),
  ...FEMALE.map((n) => [n, "female"]),
  ...UNISEX.map((n) => [n, "unisex"]),
]);

// For the tests: every list, so a name that sits in two of them is caught.
export const NAME_LISTS = { male: MALE, female: FEMALE, unisex: UNISEX };

/* A word elsewhere in the name that says it outright: the second half of
   Lakshmi Devi, Kiran Kumar, Harpreet Kaur, Shabana Begum. */
const MARKERS = {
  devi: "female",
  kumari: "female",
  bai: "female",
  ben: "female",
  begum: "female",
  bibi: "female",
  banu: "female",
  bano: "female",
  khatoon: "female",
  kaur: "female",
  ammal: "female",
  amma: "female",
  kumar: "male",
  bhai: "male",
  singh: "male",
};

/* How a given name ends, for the names no list will ever hold — the
   compounds (Senthilkumar, Tamilselvi) and the spellings (Kavithaa, Suresh
   with two esses). Only endings that are near-certain are here: "-a" and
   "-i" are not, because Krishna, Surya and Hari are men. Checked longest
   first, so -eswari is heard before -eswar. */
const ENDINGS = [
  ["lakshmi", "female"],
  ["laxmi", "female"],
  ["eswari", "female"],
  ["ishwari", "female"],
  ["ammal", "female"],
  ["mmal", "female"],
  ["selvi", "female"],
  ["kumari", "female"],
  ["devi", "female"],
  ["vathi", "female"],
  ["mathi", "female"],
  ["wathi", "female"],
  ["vathy", "female"],
  ["mathy", "female"],
  ["latha", "female"],
  ["priya", "female"],
  ["rani", "female"],
  ["shree", "female"],
  ["nisa", "female"],
  ["nissa", "female"],
  ["itha", "female"],
  ["eetha", "female"],
  ["etha", "female"],
  ["mala", "female"],
  ["begum", "female"],
  ["bai", "female"],
  ["kumar", "male"],
  ["kumaran", "male"],
  ["prakash", "male"],
  ["swamy", "male"],
  ["samy", "male"],
  ["sami", "male"],
  ["murthy", "male"],
  ["moorthy", "male"],
  ["nathan", "male"],
  ["nath", "male"],
  ["eswaran", "male"],
  ["eswar", "male"],
  ["endran", "male"],
  ["indran", "male"],
  ["endra", "male"],
  ["rajan", "male"],
  ["raj", "male"],
  ["appan", "male"],
  ["appa", "male"],
  ["aiah", "male"],
  ["iah", "male"],
  ["velu", "male"],
  ["vel", "male"],
  ["uddin", "male"],
  ["ullah", "male"],
  ["bhai", "male"],
  ["deep", "male"],
  ["esh", "male"],
  ["ish", "male"],
  ["sekar", "male"],
  ["shekar", "male"],
  ["kar", "male"],
  ["an", "male"],

  /* The second pass, from what the account's own leads left unread: counted
     by ending only, never by name. Each female ending sits beside the male
     names that share its letters, which are longer and so heard first —
     -pathi and -karthi before -thi, -raja before -aja, -uriya before -iya. */
  ["arasi", "female"],
  ["akshi", "female"],
  ["ambigai", "female"],
  ["ambal", "female"],
  ["valli", "female"],
  ["veni", "female"],
  ["rekha", "female"],
  ["shini", "female"],
  ["mari", "female"],
  ["zhi", "female"],
  ["athy", "female"],
  ["atha", "female"],
  ["utha", "female"],
  ["ila", "female"],
  ["ina", "female"],
  ["bha", "female"],
  ["ani", "female"],
  ["aja", "female"],
  ["oja", "female"],
  ["ija", "female"],
  ["iya", "female"],
  ["ini", "female"],
  ["thi", "female"],
  ["aya", "female"],
  ["ana", "female"],
  ["min", "female"],
  ["rin", "female"],
  ["pathi", "male"],
  ["pathy", "male"],
  ["murthi", "male"],
  ["moorthi", "male"],
  ["karthi", "male"],
  ["raja", "male"],
  ["uriya", "male"],
  ["vam", "male"],
  ["mugam", "male"],
  ["lingam", "male"],
  ["chalam", "male"],
  ["durai", "male"],
  ["perumal", "male"],
  ["andi", "male"],
  ["malai", "male"],
  ["guru", "male"],
  ["arasu", "male"],
  ["nth", "male"],
  ["har", "male"],
  ["war", "male"],
  ["ath", "male"],
  ["thick", "male"],
  ["thik", "male"],
  ["ram", "male"],
  ["bin", "male"],
  ["lal", "male"],
  ["win", "male"],
  ["ar", "male"],
  ["al", "male"],
  ["in", "male"],
  // Honestly either: Subramani and Kanmani, Surinder and Jaswinder.
  ["mani", "unisex"],
  ["inder", "unisex"],
].sort((a, b) => b[0].length - a[0].length);

// Endings that would misread a name no list has caught yet.
const ENDING_EXCEPTIONS = new Set(["jahan", "suman", "gnanam", "iman", "roshan", "ruhan", "parvin", "mehar"]);

function endingOf(given) {
  if (given.length < 4 || ENDING_EXCEPTIONS.has(given)) return null;
  const hit = ENDINGS.find(([end]) => given.endsWith(end) && given.length > end.length);
  return hit ? hit[1] : null;
}

/* The name as words: lower case, letters only, so "SMT. K.LAKSHMI" and
   "smt k lakshmi" read the same. */
export function nameWords(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/* The given name: the first real word once the titles are set aside. Short
   words are initials — R. Kumar, K Ramesh — and are skipped. */
export function givenName(name) {
  const parts = nameWords(name).filter((w) => !(w in TITLES));
  return parts.find((w) => w.length >= 3) || null;
}

/* The title the name opens with, if it opens with one that says a gender.
   "MS" and "MR" in capitals with no full stop are initials far more often
   than titles on this account — MS Dhoni, MR Radha — so they are not read. */
function titleOf(name) {
  const raw = String(name || "").trim().split(/[\s.]+/)[0] || "";
  const word = raw.toLowerCase();
  if (!TITLES[word]) return null;
  const dotted = new RegExp(`^\\s*${raw}\\.`).test(String(name));
  if ((word === "ms" || word === "mr") && raw === raw.toUpperCase() && !dotted) return null;
  return TITLES[word];
}

/*
  { gender, how, given } for one name. `overrides` is the account's own
  corrections, keyed by given name: { kiran: "female" }.
*/
export function genderOf(name, overrides = {}) {
  const all = nameWords(name);
  const given = givenName(name);

  if (given && GENDERS.includes(overrides?.[given])) return { gender: overrides[given], how: "override", given };

  const title = titleOf(name);
  if (title) return { gender: title, how: "title", given };

  if (!given) return { gender: "unknown", how: all.length ? "initials" : "blank", given: null };

  const listed = NAMES.get(given);
  const rest = all.filter((w) => w !== given);
  const marked = rest.map((w) => MARKERS[w]).find(Boolean);

  if (listed === "male" || listed === "female") return { gender: listed, how: "name", given };
  if (marked) return { gender: marked, how: "marker", given };
  if (listed === "unisex") return { gender: "unisex", how: "name", given };

  const ending = endingOf(given);
  if (ending) return { gender: ending, how: "ending", given };

  /* The given name told us nothing; a later word might be a given name the
     list knows — "Ms Arul Kavitha" without the title, "Raja Lakshmi" split
     in two. The first of them that is listed decides, and a Unisex one does
     not. */
  const later = rest.map((w) => NAMES.get(w)).find((g) => g === "male" || g === "female");
  if (later) return { gender: later, how: "name", given };

  return { gender: "unknown", how: "unlisted", given };
}

const tally = () => ({ leads: 0, paid: 0, converted: 0, revenue: 0 });

function count(bucket, row) {
  // A carried-in sale brings its conversion and nothing else, as in leads.js.
  if (row.convOnly) {
    if (row.converted) bucket.converted += 1;
    return;
  }
  bucket.leads += 1;
  if (row.paid) {
    bucket.paid += 1;
    bucket.revenue += Number(row.amount) || 0;
  }
  if (row.converted) bucket.converted += 1;
}

const byGender = () => Object.fromEntries(GENDERS.map((g) => [g, tally()]));

/*
  The split, over whatever rows the caller hands in — the Results page passes
  its own dated rows, so the dates on screen are the dates counted.

    totals   { male: {leads, paid, converted, revenue}, female, unisex, unknown }
    all      the same four summed
    sets     one entry per ad set with paid leads or leads, busiest first,
             plus one for leads that name no ad in the register
    toCheck  given names read as Unisex or Unknown, most paid leads first —
             the names worth a correction
*/
export function genderSplit(rows, data, overrides = {}) {
  const adByNumber = new Map((data?.ads || []).map((a) => [String(a.number).toUpperCase(), a]));
  const setById = new Map((data?.adsets || []).map((s) => [s.id, s]));
  const totals = byGender();
  const all = tally();
  const sets = new Map();
  const names = new Map();
  /* Opt-ins with no name at all. When it is every one of them the sheet is
     not sending names — a feed with no Name column, or one not mapped — and
     that is what the screen should say, not "100% Unknown". */
  let unnamed = 0;

  (rows || []).forEach((row) => {
    const { gender, given, how } = genderOf(row.name, overrides);
    if (how === "blank" && !row.convOnly) unnamed += 1;
    count(totals[gender], row);
    count(all, row);

    const ad = row.adNumber ? adByNumber.get(String(row.adNumber).toUpperCase()) : null;
    const key = ad?.adsetId && setById.has(ad.adsetId) ? ad.adsetId : "";
    if (!sets.has(key)) sets.set(key, { key, adset: setById.get(key) || null, all: tally(), ...byGender() });
    const set = sets.get(key);
    count(set[gender], row);
    count(set.all, row);

    if ((gender === "unisex" || gender === "unknown") && given && how !== "override" && !row.convOnly) {
      const id = `${gender}:${given}`;
      if (!names.has(id)) names.set(id, { given, gender, leads: 0, paid: 0 });
      const n = names.get(id);
      n.leads += 1;
      if (row.paid) n.paid += 1;
    }
  });

  return {
    totals,
    all,
    unnamed,
    sets: [...sets.values()]
      .filter((s) => s.all.leads || s.all.converted)
      // Busiest first, and the leads that name no ad at the foot whatever their size.
      .sort((a, b) => (a.key ? 0 : 1) - (b.key ? 0 : 1) || b.all.paid - a.all.paid || b.all.leads - a.all.leads),
    toCheck: [...names.values()].sort((a, b) => b.paid - a.paid || b.leads - a.leads || a.given.localeCompare(b.given)),
  };
}

// A share as a whole percentage, or null when there is nothing to share out.
export const shareOf = (part, whole) => (whole ? part / whole : null);
