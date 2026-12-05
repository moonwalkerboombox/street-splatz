// The collection file (contractURI) the site serves at /meta/collection.json and the IPFS card files
// folder holds as collection.json. One place, so both always say the same thing.
export const COLLECTION_NAME = 'Street Splatz';
export const COLLECTION_DESCRIPTION = 'Genesis Drop. 100 only. Wild flavor drops from The Machine on Base.';
// The card the collection shows as its picture.
export const COLLECTION_IMAGE_CARD = '016';

export const collectionJson = ({ image, externalLink }) => JSON.stringify({
  name: COLLECTION_NAME,
  description: COLLECTION_DESCRIPTION,
  image,
  external_link: externalLink,
}, null, 2);
