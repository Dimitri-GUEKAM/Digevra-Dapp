// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC721URIStorage} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721URIStorage.sol";
import {ERC2981} from "@openzeppelin/contracts/token/common/ERC2981.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract DIGEVRANFT is ERC721, ERC721URIStorage, ERC2981, Ownable, ReentrancyGuard {
    uint256 public constant OFFICIAL_SUPPLY = 10;
    uint96 public constant ROYALTY_BPS = 500;

    uint256 public officialMinted;

    error InvalidRecipient();
    error InvalidRoyaltyReceiver();
    error OfficialCollectionSoldOut();
    error InvalidTokenURI();

    constructor(address royaltyReceiver)
        ERC721("DIGEVRA GENESIS", "DGNFT")
        Ownable(msg.sender)
    {
        if (royaltyReceiver == address(0)) revert InvalidRoyaltyReceiver();
        _setDefaultRoyalty(royaltyReceiver, ROYALTY_BPS);
    }

    function mintOfficial(address recipient, string calldata uri)
        external
        onlyOwner
        nonReentrant
        returns (uint256 tokenId)
    {
        if (recipient == address(0)) revert InvalidRecipient();
        if (!_isIpfsURI(uri)) revert InvalidTokenURI();
        if (officialMinted >= OFFICIAL_SUPPLY) revert OfficialCollectionSoldOut();

        tokenId = officialMinted + 1;
        officialMinted = tokenId;
        _safeMint(recipient, tokenId);
        _setTokenURI(tokenId, uri);
    }

    function tokenURI(uint256 tokenId)
        public
        view
        override(ERC721, ERC721URIStorage)
        returns (string memory)
    {
        return super.tokenURI(tokenId);
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC721, ERC721URIStorage, ERC2981)
        returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }

    function _isIpfsURI(string calldata uri) private pure returns (bool) {
        bytes calldata value = bytes(uri);
        return value.length > 7 &&
            value[0] == "i" &&
            value[1] == "p" &&
            value[2] == "f" &&
            value[3] == "s" &&
            value[4] == ":" &&
            value[5] == "/" &&
            value[6] == "/";
    }
}

contract DigevraCommunityNFT is ERC721, ERC721URIStorage, ERC2981, ReentrancyGuard {
    uint96 public constant MAX_ROYALTY_BPS = 500;

    uint256 private _nextTokenId = 1;
    mapping(uint256 tokenId => address creator) public creatorOf;

    error InvalidTokenURI();

    constructor() ERC721("DIGEVRA Community NFT", "DGCNFT") {}

    function mint(string calldata uri) external nonReentrant returns (uint256 tokenId) {
        if (!_isIpfsURI(uri)) revert InvalidTokenURI();

        tokenId = _nextTokenId++;
        creatorOf[tokenId] = msg.sender;
        _safeMint(msg.sender, tokenId);
        _setTokenURI(tokenId, uri);
        _setTokenRoyalty(tokenId, msg.sender, MAX_ROYALTY_BPS);
    }

    function tokenURI(uint256 tokenId)
        public
        view
        override(ERC721, ERC721URIStorage)
        returns (string memory)
    {
        return super.tokenURI(tokenId);
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC721, ERC721URIStorage, ERC2981)
        returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }

    function _isIpfsURI(string calldata uri) private pure returns (bool) {
        bytes calldata value = bytes(uri);
        return value.length > 7 &&
            value[0] == "i" &&
            value[1] == "p" &&
            value[2] == "f" &&
            value[3] == "s" &&
            value[4] == ":" &&
            value[5] == "/" &&
            value[6] == "/";
    }
}
