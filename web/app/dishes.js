// Dishes the planner suggests from the first day, and the pictures of
// ingredients. A dish becomes one of the family's own recipes as soon as
// someone picks it. Where the photos come from: THIRD-PARTY.md.
import { t, lang } from './texts.js'

const part = (name, amount = 0, unit = '') => ({ name, amount, unit })
// slots: the meals a dish suits best. kcal, protein, carbs and fat are
// estimates for one person, amounts are for two.
export const dishes = () => [
  { idea: 'avocado-toast', title: t('Avocado toast'), slots: 'breakfast snack', prep: 7, cook: 5, kcal: 500, protein: 13, carbs: 56, fat: 25,
    ingredients: [part(t('Avocado'), 2), part(t('Bread'), 200, 'g'), part(t('Lemon'), 0.5), part(t('Sesame seeds'), 10, 'g')],
    steps: [t('Toast the bread until it is crisp.'), t('Slice the avocado and squeeze the lemon over it.'), t('Lay the avocado on the bread and sprinkle it with sesame seeds.')] },
  { idea: 'berry-pancakes', title: t('Berry pancakes'), slots: 'breakfast snack', prep: 10, cook: 15, kcal: 460, protein: 14, carbs: 84, fat: 7,
    ingredients: [part(t('Flour'), 150, 'g'), part(t('Milk'), 200, 'ml'), part(t('Eggs'), 1), part(t('Strawberries'), 150, 'g'), part(t('Blueberries'), 50, 'g'), part(t('Honey'), 30, 'g')],
    steps: [t('Whisk the flour, milk and eggs into a smooth batter.'), t('Fry small pancakes in a hot pan, two minutes on each side.'), t('Stack them, add the strawberries and blueberries and pour the honey over them.')] },
  { idea: 'smoothie-bowl', title: t('Blueberry smoothie bowl'), slots: 'breakfast snack', prep: 10, cook: 0, kcal: 300, protein: 6, carbs: 47, fat: 10,
    ingredients: [part(t('Bananas'), 2), part(t('Blueberries'), 250, 'g'), part(t('Yoghurt'), 200, 'g'), part(t('Coconut flakes'), 20, 'g')],
    steps: [t('Slice the bananas and freeze them, best the evening before.'), t('Blend the bananas, blueberries and yoghurt until creamy.'), t('Pour everything into bowls and sprinkle it with coconut flakes.')] },
  { idea: 'masala-omelette', title: t('Masala omelette'), slots: 'breakfast', prep: 8, cook: 7, kcal: 220, protein: 14, carbs: 5, fat: 16,
    ingredients: [part(t('Eggs'), 4), part(t('Onion'), 1), part(t('Tomatoes'), 1), part(t('Chillies'), 1), part(t('Coriander'), 10, 'g')],
    steps: [t('Chop the onion, tomatoes, chillies and coriander finely.'), t('Beat the eggs and stir in the vegetables and some salt.'), t('Fry in a little oil until golden on both sides.')] },
  { idea: 'mushroom-pasta', title: t('Mushroom pasta'), slots: 'lunch dinner', prep: 10, cook: 15, kcal: 680, protein: 27, carbs: 92, fat: 23,
    ingredients: [part(t('Pasta'), 250, 'g'), part(t('Mushrooms'), 300, 'g'), part(t('Butter'), 30, 'g'), part(t('Sage'), 10, 'g'), part(t('Parmesan'), 50, 'g')],
    steps: [t('Boil the pasta in salted water and keep a cup of the water.'), t('Fry the mushrooms in the butter until brown, then add the sage.'), t('Toss the pasta with the mushrooms and a little of the water, and grate the parmesan over it.')] },
  { idea: 'rainbow-salad', title: t('Rainbow salad'), slots: 'lunch snack', prep: 20, cook: 0, kcal: 200, protein: 3, carbs: 17, fat: 13,
    ingredients: [part(t('Red cabbage'), 200, 'g'), part(t('Carrots'), 2), part(t('Peppers'), 1), part(t('Lemon'), 1), part(t('Olive oil'), 30, 'ml'), part(t('Coriander'), 10, 'g')],
    steps: [t('Cut the red cabbage, carrots and peppers into thin strips.'), t('Mix the juice of the lemon, the olive oil and some salt into a dressing.'), t('Toss everything and scatter the coriander over it.')] },
  { idea: 'chickpea-curry', title: t('Chickpea curry'), slots: 'lunch dinner', prep: 10, cook: 25, kcal: 420, protein: 17, carbs: 57, fat: 14,
    ingredients: [part(t('Onion'), 1), part(t('Ginger'), 15, 'g'), part(t('Garlic'), 1), part(t('Tomatoes'), 3), part(t('Garam masala'), 10, 'g'), part(t('Chickpeas'), 400, 'g')],
    steps: [t('Fry the onion, ginger and garlic until golden.'), t('Add the tomatoes and garam masala and cook them to a thick sauce.'), t('Stir in the cooked chickpeas and simmer for 15 minutes.')] },
  { idea: 'butter-chicken', title: t('Butter chicken'), slots: 'dinner lunch', prep: 15, cook: 25, kcal: 550, protein: 49, carbs: 14, fat: 33,
    ingredients: [part(t('Chicken'), 400, 'g'), part(t('Yoghurt'), 100, 'g'), part(t('Garam masala'), 10, 'g'), part(t('Butter'), 30, 'g'), part(t('Tomatoes'), 4), part(t('Cream'), 100, 'ml')],
    steps: [t('Mix the chicken with the yoghurt and garam masala and leave it for 30 minutes.'), t('Fry the chicken in the butter, add the tomatoes and simmer for 15 minutes.'), t('Stir in the cream just before serving.')] },
  { idea: 'paneer-butter-masala', title: t('Paneer butter masala'), slots: 'dinner lunch', prep: 10, cook: 25, kcal: 690, protein: 26, carbs: 17, fat: 58,
    ingredients: [part(t('Onion'), 1), part(t('Tomatoes'), 4), part(t('Butter'), 30, 'g'), part(t('Garam masala'), 10, 'g'), part(t('Cream'), 100, 'ml'), part(t('Paneer'), 250, 'g')],
    steps: [t('Cook the onion and tomatoes until soft, then blend them.'), t('Melt the butter, add the garam masala and the sauce and let it simmer.'), t('Stir in the cream and paneer and warm it through.')] },
  { idea: 'dal-tadka', title: t('Dal tadka'), slots: 'lunch dinner', prep: 10, cook: 25, kcal: 490, protein: 26, carbs: 70, fat: 12,
    ingredients: [part(t('Red lentils'), 200, 'g'), part(t('Tomatoes'), 2), part(t('Onion'), 1), part(t('Garlic'), 1), part(t('Cumin'), 5, 'g'), part(t('Chillies'), 2)],
    steps: [t('Boil the lentils with the tomatoes until soft, about 20 minutes.'), t('Fry the onion, garlic, cumin and chillies in hot oil.'), t('Pour it over the lentils and stir.')] },
  { idea: 'okra-masala', title: t('Okra masala'), slots: 'lunch dinner', prep: 10, cook: 20, kcal: 210, protein: 5, carbs: 20, fat: 12,
    ingredients: [part(t('Okra'), 300, 'g'), part(t('Cumin'), 5, 'g'), part(t('Onion'), 1), part(t('Tomatoes'), 2), part(t('Coriander'), 10, 'g')],
    steps: [t('Wash the okra, dry it well and cut it into pieces.'), t('Fry the cumin and onion, then add the tomatoes.'), t('Add the okra, cook it uncovered until soft and scatter the coriander over it.')] },
  { idea: 'khichdi', title: t('Khichdi'), slots: 'dinner lunch', prep: 5, cook: 30, kcal: 440, protein: 17, carbs: 70, fat: 10,
    ingredients: [part(t('Rice'), 100, 'g'), part(t('Red lentils'), 100, 'g'), part(t('Ginger'), 10, 'g'), part(t('Cumin'), 5, 'g'), part(t('Butter'), 20, 'g')],
    steps: [t('Wash the rice and lentils until the water stays clear.'), t('Fry the ginger and cumin in the butter.'), t('Add the rice, lentils and a litre of water and cook until soft.')] },
].map((d) => ({ ...d, serves: 2, steps: d.steps.join('\n'), photo: `/food/dishes/${d.idea}.webp`, tags: [] }))

const wiki = 'https://commons.wikimedia.org/wiki/File:'
/** Who took the photo of a dish, and under which licence. */
export const credits = {
  'masala-omelette': ['SwingingUvula', 'CC BY-SA 4.0', wiki + 'Masala_omelette.JPG'],
  'chickpea-curry': ['Simon Law', 'CC BY-SA 2.0', wiki + 'Chana_masala.jpg'],
  'butter-chicken': ['Yuvraj Singh 97', 'CC BY-SA 4.0', wiki + 'Butter_Chicken_%26_Butter_Naan_-_Home_-_Chandigarh_-_India_-_0006.jpg'],
  'paneer-butter-masala': ['Charvi Kakwani', 'CC BY-SA 4.0', wiki + 'Paneer_Makhani_Veggie.jpeg'],
  'dal-tadka': ['AugustineKajur', 'CC BY-SA 4.0', wiki + 'Dal_Tadka-Delhi.jpg'],
  'okra-masala': ['Monali.mishra', 'CC BY-SA 4.0', wiki + 'Bhindi_Masala.jpg'],
  khichdi: ['Rpande', 'CC BY-SA 4.0', wiki + 'Dall_Khichdi.jpg'],
}

// ---- Pictures of ingredients ----

// file name: English and German words. The words of the other languages come
// from the ingredients of the dishes above.
const words = {
  tomato: 'tomato,cherry tomato,tomate,kirschtomate', onion: 'onion,shallot,zwiebel,schalotte', garlic: 'garlic,knoblauch,knoblauchzehe', eggs: 'egg,ei,eier', chicken: 'chicken,chicken breast,turkey,hähnchen,huhn,hühnerbrust,hähnchenbrust,pute',
  cheese: 'cheese,parmesan,cheddar,gouda,käse,emmentaler', rice: 'rice,basmati rice,basmati,reis', pasta: 'pasta,spaghetti,penne,noodle,macaroni,fusilli,nudel', avocado: 'avocado', carrot: 'carrot,karotte,möhre', broccoli: 'broccoli,brokkoli',
  potato: 'potato,kartoffel,aloo', 'bell-pepper': 'pepper,bell pepper,capsicum,paprika,paprikaschote', mushrooms: 'mushroom,champignon,pilz', spinach: 'spinach,palak,spinat', lemon: 'lemon,lemon juice,zitrone,zitronensaft', cucumber: 'cucumber,gurke',
  'olive-oil': 'olive oil,olivenöl', salt: 'salt,salz', 'black-pepper': 'black pepper,ground pepper,pepper powder,pfeffer', flour: 'flour,atta,maida,mehl', butter: 'butter,ghee', sugar: 'sugar,zucker', milk: 'milk,oat milk,milch,hafermilch', 'soy-sauce': 'soy sauce,sojasauce,sojasoße',
  cinnamon: 'cinnamon,zimt', basil: 'basil,basilikum', salmon: 'salmon,fish,lachs,fisch', 'beef-steak': 'beef,steak,rind,rindfleisch', 'pork-tenderloin': 'pork,schweinefleisch,schweinefilet', 'ground-beef': 'mince,minced meat,ground beef,keema,hackfleisch', shrimp: 'shrimp,prawn,garnele',
  tofu: 'tofu,paneer,feta', yogurt: 'yoghurt,yogurt,curd,quark,skyr,joghurt', cream: 'cream,sour cream,sahne,schmand', 'cottage-cheese': 'cottage cheese,ricotta,mozzarella,hüttenkäse,frischkäse', zucchini: 'zucchini,courgette', eggplant: 'aubergine,eggplant,brinjal', lettuce: 'lettuce,salad,salat,kopfsalat',
  cabbage: 'cabbage,kohl,weißkohl', cauliflower: 'cauliflower,gobi,blumenkohl', peas: 'pea,erbse', 'green-beans': 'bean,green bean,bohne', 'sweet-potato': 'sweet potato,süßkartoffel', pumpkin: 'pumpkin,squash,kürbis', apple: 'apple,apfel,äpfel', banana: 'banana,banane', orange: 'orange', strawberry: 'strawberry,strawberries,erdbeere',
  blueberry: 'blueberry,blueberries,heidelbeere,blaubeere', pear: 'pear,birne', grapes: 'grape,traube', mango: 'mango,mangoes', peach: 'peach,peaches,pfirsich', oats: 'oat,oatmeal,haferflocke', lentils: 'lentil,red lentil,dal,daal,toor dal,moong dal,linse,rote linse', chickpeas: 'chickpea,chana,kichererbse', 'kidney-beans': 'kidney bean,rajma,kidneybohne',
  'canned-tomatoes': 'tinned tomatoes,canned tomatoes,chopped tomatoes,passata,tomato paste,dosentomate,gehackte tomate,tomatenmark', honey: 'honey,maple syrup,honig', cocoa: 'cocoa,cocoa powder,kakao', walnuts: 'walnut,walnuss,walnüsse', paprika: 'paprika powder,chilli powder,red chilli powder,paprikapulver,chilipulver', ginger: 'ginger,ingwer',
  leek: 'leek,lauch,porree', celery: 'celery,sellerie', pineapple: 'pineapple,ananas', quinoa: 'quinoa', couscous: 'couscous,semolina,rava,bulgur,grieß', bread: 'bread,toast,sourdough,baguette,roll,naan,brot,brötchen', 'vegetable-oil': 'oil,sunflower oil,rapeseed oil,vegetable oil,öl,sonnenblumenöl,rapsöl,pflanzenöl',
  'coconut-oil': 'coconut,coconut oil,coconut milk,coconut flakes,kokosnuss,kokosöl,kokosmilch,kokosraspel', vinegar: 'vinegar,essig', oregano: 'oregano,mixed herbs', curry: 'curry powder,turmeric,currypulver,kurkuma', cumin: 'cumin,cumin seeds,jeera,kreuzkümmel', 'chili-flakes': 'chilli flakes,chili flakes,chiliflocken', 'bay-leaf': 'bay leaf,bay leaves,lorbeerblatt,lorbeerblätter',
  parsley: 'parsley,petersilie', dill: 'dill', thyme: 'thyme,thymian', 'white-sesame-dry': 'sesame,sesame seed,sesam', 'cumin-dry': 'garam masala,masala,coriander powder,ground cumin,sambar powder', rosemary: 'rosemary,rosmarin', mint: 'mint,minze', sage: 'sage,salbei', chives: 'chive,schnittlauch', cilantro: 'coriander,cilantro,fresh coriander,koriander,curry leaves',
  arugula: 'rocket,arugula,rucola', kale: 'kale,grünkohl', beetroot: 'beetroot,rote bete', radish: 'radish,radishes,radieschen,rettich', asparagus: 'asparagus,spargel', fennel: 'fennel,fenchel', okra: 'okra,bhindi,lady finger', 'brussels-sprouts': 'brussels sprout,rosenkohl', sweetcorn: 'corn,sweetcorn,mais', 'spring-onion': 'spring onion,scallion,frühlingszwiebel',
  'red-onion': 'red onion,rote zwiebel', 'red-cabbage': 'red cabbage,rotkohl', 'fresh-chili': 'chilli,chillies,chili,green chilli,red chilli,chilischote', kiwi: 'kiwi', raspberry: 'raspberry,raspberries,himbeere', blackberry: 'blackberry,blackberries,brombeere', cherries: 'cherry,cherries,kirsche', plum: 'plum,pflaume,zwetschge', apricot: 'apricot,aprikose', fig: 'fig,feige',
  pomegranate: 'pomegranate,granatapfel', watermelon: 'watermelon,wassermelone', cantaloupe: 'melon,melone', lime: 'lime,limette', 'almonds-dry': 'almond,mandel', 'pistachios-dry': 'pistachio,pistazie', 'peanuts-dry': 'peanut,cashew,cashew nut,erdnuss,erdnüsse,cashewkern,nüsse,nuts', nutmeg: 'nutmeg,muskat,muskatnuss', 'star-anise': 'star anise,sternanis',
}
const plain = (x) => x.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').trim()
const oneOf = (w) => w.replace(/(?<=...)(oes|es|en|s|n)$/, (e) => (e === 'oes' ? 'o' : ''))
let known = null, knownFor = ''
function table() {
  if (knownFor === lang.code) return known
  knownFor = lang.code
  known = new Map()
  const learn = (word, file) => { const p = plain(word); if (!known.has(p)) known.set(p, file); if (!known.has(oneOf(p))) known.set(oneOf(p), file) }
  const english = [['Avocado', t('Avocado')], ['Bread', t('Bread')], ['Lemon', t('Lemon')], ['Sesame seeds', t('Sesame seeds')], ['Flour', t('Flour')], ['Milk', t('Milk')], ['Eggs', t('Eggs')], ['Strawberries', t('Strawberries')], ['Blueberries', t('Blueberries')], ['Honey', t('Honey')], ['Bananas', t('Bananas')], ['Yoghurt', t('Yoghurt')], ['Coconut flakes', t('Coconut flakes')], ['Onion', t('Onion')], ['Tomatoes', t('Tomatoes')], ['Chillies', t('Chillies')], ['Coriander', t('Coriander')], ['Pasta', t('Pasta')], ['Mushrooms', t('Mushrooms')], ['Butter', t('Butter')], ['Sage', t('Sage')], ['Parmesan', t('Parmesan')], ['Red cabbage', t('Red cabbage')], ['Carrots', t('Carrots')], ['Peppers', t('Peppers')], ['Olive oil', t('Olive oil')], ['Ginger', t('Ginger')], ['Garlic', t('Garlic')], ['Garam masala', t('Garam masala')], ['Chickpeas', t('Chickpeas')], ['Chicken', t('Chicken')], ['Cream', t('Cream')], ['Paneer', t('Paneer')], ['Red lentils', t('Red lentils')], ['Cumin', t('Cumin')], ['Okra', t('Okra')], ['Rice', t('Rice')]]
  const files = new Map(Object.entries(words).flatMap(([f, list]) => list.split(',').flatMap((w) => [[plain(w), f], [oneOf(plain(w)), f]])))
  for (const [en, here] of english) { const f = files.get(plain(en)) || files.get(oneOf(plain(en))); if (f) learn(here, f) }
  for (const [f, list] of Object.entries(words)) for (const w of list.split(',')) learn(w, f)
  return known
}
/** The picture that goes with an ingredient, or null: "2 large red onions, chopped" finds the red onion. */
export function foodPicture(name) {
  const all = table(), w = plain(name).replace(/\(.*?\)/g, ' ').split(',')[0].split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  for (let size = Math.min(3, w.length); size > 0; size--) for (let i = w.length - size; i >= 0; i--) {
    const x = w.slice(i, i + size).join(' '), hit = all.get(x) || all.get(oneOf(x))
    if (hit) return `/food/${hit}.webp`
  }
  return null
}
/** The same for what is bought or kept, where names come in the plural: Apples, Grapes. */
export const goodsPicture = (name) => foodPicture(name) || foodPicture(name.replace(/s$/i, ''))
