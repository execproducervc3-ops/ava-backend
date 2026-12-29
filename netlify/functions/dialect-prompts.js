// The dialect exercise questions.
//
// Every exercise is 10 questions. The first exercise a person does starts with the 3 ANCHORS (the same for everyone, at the same
// places in the list, so accuracy can be compared across speakers) plus 7 drawn from the POOL. Any later exercise is 10 drawn from
// the POOL. A question a person has already been given is never drawn for them again, and no more than 2 come from one theme.
//
// To change a question: edit its text here (keep the id). To add one: add a line to the pool with a new, unused id. To remove one:
// delete its line. Answers already saved keep the question text they were given with, so editing never changes old answers.
// The numbers in the ids match the numbers in the reviewed draft (q31 = question 31).
const ANCHORS = [
  {"id": "a1", "text": "How would you ask someone, \"Where are you going?\" at home?"},
  {"id": "a2", "text": "Count from one to twenty, the way you would count out loud."},
  {"id": "a3", "text": "Say these places the way you pronounce them: Kingstown, Georgetown, Chateaubelair, Bequia, Mustique, Union Island."}
];

const POOL = [
  // greetings-and-manners
  {"id": "q1", "theme": "greetings-and-manners", "text": "Say hello to a friend you haven't seen in a while, the way you really would."},
  {"id": "q2", "theme": "greetings-and-manners", "text": "How would you greet an older person you respect?"},
  {"id": "q3", "theme": "greetings-and-manners", "text": "How would you say goodbye when you are leaving a gathering?"},
  {"id": "q4", "theme": "greetings-and-manners", "text": "How would you thank someone who helped you a lot?"},
  {"id": "q5", "theme": "greetings-and-manners", "text": "How would you apologise to someone you have wronged?"},
  {"id": "q6", "theme": "greetings-and-manners", "text": "How would you ask someone to excuse you as you pass through a crowd?"},
  {"id": "q7", "theme": "greetings-and-manners", "text": "Someone says \"How are you?\" How do you answer when things are good? And when things are not?"},
  {"id": "q8", "theme": "greetings-and-manners", "text": "How would you welcome a visitor into your home?"},
  {"id": "q9", "theme": "greetings-and-manners", "text": "How would you ask a stranger for help?"},
  {"id": "q10", "theme": "greetings-and-manners", "text": "How would you congratulate someone on good news?"},
  // everyday-talk
  {"id": "q11", "theme": "everyday-talk", "text": "How would you tell someone to hurry up?"},
  {"id": "q12", "theme": "everyday-talk", "text": "How would you tell someone to wait a moment?"},
  {"id": "q13", "theme": "everyday-talk", "text": "How would you say you are very tired?"},
  {"id": "q14", "theme": "everyday-talk", "text": "How would you say something is really good? And really bad?"},
  {"id": "q15", "theme": "everyday-talk", "text": "How do you say yes, and how do you say no, in different ways?"},
  {"id": "q16", "theme": "everyday-talk", "text": "How would you say you do not know, or do not understand?"},
  {"id": "q17", "theme": "everyday-talk", "text": "How would you say you are surprised?"},
  {"id": "q18", "theme": "everyday-talk", "text": "How would you say something is very big? And very small?"},
  {"id": "q19", "theme": "everyday-talk", "text": "How would you say a person is lazy? And hardworking?"},
  {"id": "q20", "theme": "everyday-talk", "text": "How would you say that you are not bothered?"},
  // food-and-cooking
  {"id": "q21", "theme": "food-and-cooking", "text": "Tell me what you would cook or eat on a Sunday, in your own words."},
  {"id": "q22", "theme": "food-and-cooking", "text": "Explain how to cook one dish you know well, as if talking to a young cousin."},
  {"id": "q23", "theme": "food-and-cooking", "text": "Name some local foods or drinks and say what you like about them."},
  {"id": "q24", "theme": "food-and-cooking", "text": "How would you tell someone you are hungry, and ask what is for dinner?"},
  {"id": "q25", "theme": "food-and-cooking", "text": "You are at a food stand. How would you order, and ask for a little more?"},
  {"id": "q26", "theme": "food-and-cooking", "text": "How would you describe a food that is delicious?"},
  {"id": "q27", "theme": "food-and-cooking", "text": "What do you say when food is too hot? Too salty? Not enough seasoning?"},
  {"id": "q28", "theme": "food-and-cooking", "text": "Describe your favourite fruit to someone who has never had it."},
  {"id": "q29", "theme": "food-and-cooking", "text": "How would you ask someone to pass you something at the table?"},
  {"id": "q30", "theme": "food-and-cooking", "text": "How would you offer food to a guest who says they are not hungry?"},
  // market-and-money
  {"id": "q31", "theme": "market-and-money", "text": "You are at the market and the price is too high. How would you bargain?"},
  {"id": "q32", "theme": "market-and-money", "text": "Say a price out loud the way you would in a shop, for example twelve dollars fifty."},
  {"id": "q33", "theme": "market-and-money", "text": "How would you ask how much something costs?"},
  {"id": "q34", "theme": "market-and-money", "text": "How would you say something is too expensive? And a good price?"},
  {"id": "q35", "theme": "market-and-money", "text": "How would you ask for change?"},
  {"id": "q36", "theme": "market-and-money", "text": "Say these amounts out loud: five dollars, twenty-five cents, one hundred and fifty dollars."},
  {"id": "q37", "theme": "market-and-money", "text": "How would you tell a seller you will come back later?"},
  {"id": "q38", "theme": "market-and-money", "text": "How would you ask if a shop is open?"},
  {"id": "q39", "theme": "market-and-money", "text": "Describe what you would buy at the market on a Saturday morning."},
  {"id": "q40", "theme": "market-and-money", "text": "How would you say you have no money right now?"},
  // getting-around
  {"id": "q41", "theme": "getting-around", "text": "You are on the bus and you need the driver to stop. What do you say?"},
  {"id": "q42", "theme": "getting-around", "text": "You need a taxi. Say where you are and where you want to go."},
  {"id": "q43", "theme": "getting-around", "text": "How would you tell someone how to get to the nearest shop from where you are?"},
  {"id": "q44", "theme": "getting-around", "text": "How would you ask someone for directions to a place you do not know?"},
  {"id": "q45", "theme": "getting-around", "text": "How would you say a place is far? And close by?"},
  {"id": "q46", "theme": "getting-around", "text": "How would you tell a driver to slow down?"},
  {"id": "q47", "theme": "getting-around", "text": "You missed the ferry or the bus. How would you say it?"},
  {"id": "q48", "theme": "getting-around", "text": "How would you tell someone the road is bad?"},
  {"id": "q49", "theme": "getting-around", "text": "How would you say you are lost?"},
  {"id": "q50", "theme": "getting-around", "text": "How would you describe your trip to town, as if talking to a friend?"},
  // weather-and-nature
  {"id": "q51", "theme": "weather-and-nature", "text": "It is pouring rain and you are late. Tell someone what happened."},
  {"id": "q52", "theme": "weather-and-nature", "text": "How would you complain that the weather is too hot?"},
  {"id": "q53", "theme": "weather-and-nature", "text": "How would you say the sea is rough today?"},
  {"id": "q54", "theme": "weather-and-nature", "text": "How would you describe a beautiful morning?"},
  {"id": "q55", "theme": "weather-and-nature", "text": "What do you say when a strong wind is blowing?"},
  {"id": "q56", "theme": "weather-and-nature", "text": "How would you tell a child to come out of the rain?"},
  {"id": "q57", "theme": "weather-and-nature", "text": "Describe the sound of the rainy season to someone who has never heard it."},
  {"id": "q58", "theme": "weather-and-nature", "text": "How would you say the day is perfect for the beach?"},
  {"id": "q59", "theme": "weather-and-nature", "text": "How would you talk about a dry spell with no rain?"},
  {"id": "q60", "theme": "weather-and-nature", "text": "Describe the view from a place you like, in your own words."},
  // family-and-people
  {"id": "q61", "theme": "family-and-people", "text": "Tell me about someone in your family, without saying their name."},
  {"id": "q62", "theme": "family-and-people", "text": "How would you talk to a young child who is crying?"},
  {"id": "q63", "theme": "family-and-people", "text": "A child is doing something they should not. What would you say to them?"},
  {"id": "q64", "theme": "family-and-people", "text": "How would you tell a friend to stop worrying?"},
  {"id": "q65", "theme": "family-and-people", "text": "How would you tell someone to mind their own business?"},
  {"id": "q66", "theme": "family-and-people", "text": "How do you talk to your best friend?"},
  {"id": "q67", "theme": "family-and-people", "text": "How would you talk to someone who is telling a long story?"},
  {"id": "q68", "theme": "family-and-people", "text": "Say something your grandparents used to say."},
  {"id": "q69", "theme": "family-and-people", "text": "How would you speak to someone who is in a bad mood?"},
  {"id": "q70", "theme": "family-and-people", "text": "How would you say a person is kind? And rude?"},
  // feelings-and-reactions
  {"id": "q71", "theme": "feelings-and-reactions", "text": "You hear some shocking news. How do you react?"},
  {"id": "q72", "theme": "feelings-and-reactions", "text": "How would you say you are happy? Very happy?"},
  {"id": "q73", "theme": "feelings-and-reactions", "text": "How would you say you are angry?"},
  {"id": "q74", "theme": "feelings-and-reactions", "text": "How would you say you are worried?"},
  {"id": "q75", "theme": "feelings-and-reactions", "text": "How would you say you are proud of someone?"},
  {"id": "q76", "theme": "feelings-and-reactions", "text": "How would you say you are afraid?"},
  {"id": "q77", "theme": "feelings-and-reactions", "text": "How would you say you are bored?"},
  {"id": "q78", "theme": "feelings-and-reactions", "text": "Two people are arguing about something small. What might they say?"},
  {"id": "q79", "theme": "feelings-and-reactions", "text": "How would you comfort a friend who had bad luck?"},
  {"id": "q80", "theme": "feelings-and-reactions", "text": "How would you laugh at something funny, and say why it is funny?"},
  // carnival-music-and-culture
  {"id": "q81", "theme": "carnival-music-and-culture", "text": "Describe carnival, or Vincy Mas, to someone who has never seen it."},
  {"id": "q82", "theme": "carnival-music-and-culture", "text": "Say how you feel when your favourite kind of music plays."},
  {"id": "q83", "theme": "carnival-music-and-culture", "text": "How would you tell friends to come join the party?"},
  {"id": "q84", "theme": "carnival-music-and-culture", "text": "How would you describe a good fete?"},
  {"id": "q85", "theme": "carnival-music-and-culture", "text": "How would you describe someone who dances very well?"},
  {"id": "q86", "theme": "carnival-music-and-culture", "text": "Tell me about a festival or celebration you enjoy."},
  {"id": "q87", "theme": "carnival-music-and-culture", "text": "How would you invite someone to lime?"},
  {"id": "q88", "theme": "carnival-music-and-culture", "text": "How would you tell someone a show is about to begin?"},
  {"id": "q89", "theme": "carnival-music-and-culture", "text": "How would you describe a great singer or band?"},
  {"id": "q90", "theme": "carnival-music-and-culture", "text": "What do you say to cheer on someone in a competition?"},
  // work-school-and-the-phone
  {"id": "q91", "theme": "work-school-and-the-phone", "text": "Pretend you are calling a friend who has not answered. Leave a voice message."},
  {"id": "q92", "theme": "work-school-and-the-phone", "text": "You are running late for a meeting. Call and explain."},
  {"id": "q93", "theme": "work-school-and-the-phone", "text": "How would you tell your boss you need a day off?"},
  {"id": "q94", "theme": "work-school-and-the-phone", "text": "How would you tell someone you will call back later?"},
  {"id": "q95", "theme": "work-school-and-the-phone", "text": "How would you ask someone to repeat what they said?"},
  {"id": "q96", "theme": "work-school-and-the-phone", "text": "How would you explain something difficult to a friend?"},
  {"id": "q97", "theme": "work-school-and-the-phone", "text": "Say today's date and what time it is, as you would say it to someone."},
  {"id": "q98", "theme": "work-school-and-the-phone", "text": "How would you ask a customer what they want?"},
  {"id": "q99", "theme": "work-school-and-the-phone", "text": "Tell me about your day the way you would tell a friend on the phone."},
  {"id": "q100", "theme": "work-school-and-the-phone", "text": "How would you tell someone good luck on their first day of work?"},
  // stories-and-opinions
  {"id": "q101", "theme": "stories-and-opinions", "text": "Tell a short story from when you were growing up."},
  {"id": "q102", "theme": "stories-and-opinions", "text": "What advice would you give a young person starting out in life?"},
  {"id": "q103", "theme": "stories-and-opinions", "text": "A visitor asks what to do in St Vincent. What do you tell them?"},
  {"id": "q104", "theme": "stories-and-opinions", "text": "Say something you are proud of about where you are from."},
  {"id": "q105", "theme": "stories-and-opinions", "text": "Say something you would ask AVA, if you could ask her anything."},
  {"id": "q106", "theme": "stories-and-opinions", "text": "Tell me a word or phrase you use that visitors might not understand, and what it means."},
  {"id": "q107", "theme": "stories-and-opinions", "text": "What is something you miss from the old days?"},
  {"id": "q108", "theme": "stories-and-opinions", "text": "What would you change to make your community better?"},
  {"id": "q109", "theme": "stories-and-opinions", "text": "Describe a happy memory in your own words."},
  {"id": "q110", "theme": "stories-and-opinions", "text": "Say anything you like that you think AVA should be able to understand."},
];

const EXERCISE_SIZE = 10, PER_THEME_MAX = 2, ANCHOR_SLOTS = [0, 4, 9];
const ALL = ANCHORS.concat(POOL);
const BY_ID = Object.fromEntries(ALL.map(x => [x.id, x]));

// Which questions make up one exercise. seen = ids this person has been given before; first = true for their first exercise;
// rand = a function returning 0..1 (a test passes its own). Returns a list of ids (fewer than 10 if the pool runs low, empty if
// there is nothing new left to ask).
function draw(seen, first, rand) {
  rand = rand || Math.random;
  const gone = new Set(seen || []);
  const need = first ? EXERCISE_SIZE - ANCHORS.length : EXERCISE_SIZE;
  const left = POOL.filter(q => !gone.has(q.id));
  for (let i = left.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [left[i], left[j]] = [left[j], left[i]]; }
  const picked = [], count = {};
  for (const q of left) { if (picked.length >= need) break; if ((count[q.theme] || 0) >= PER_THEME_MAX) continue; count[q.theme] = (count[q.theme] || 0) + 1; picked.push(q.id); }
  for (const q of left) { if (picked.length >= need) break; if (!picked.includes(q.id)) picked.push(q.id); } // theme limit relaxed only when the pool is nearly used up
  if (!first) return picked;
  const ids = picked.slice(); const out = [];
  for (let i = 0, a = 0, r = 0; i < ids.length + ANCHORS.length; i++) out.push(ANCHOR_SLOTS.includes(i) && a < ANCHORS.length ? ANCHORS[a++].id : ids[r++]);
  return out.filter(Boolean);
}

module.exports = { ANCHORS, POOL, ALL, BY_ID, EXERCISE_SIZE, draw };
