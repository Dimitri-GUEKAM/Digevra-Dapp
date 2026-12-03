// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC2981} from "@openzeppelin/contracts/interfaces/IERC2981.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract DIGEVRAMarketplace is ReentrancyGuard {
    uint256 public constant MAX_PAGE_SIZE = 100;

    struct Listing {
        address seller;
        address nft;
        uint256 tokenId;
        uint256 price;
    }

    uint256 public nextListingId = 1;
    mapping(uint256 listingId => Listing listing) private _listings;
    mapping(address nft => mapping(uint256 tokenId => uint256 listingId)) public listingForToken;
    uint256[] private _activeListingIds;
    mapping(uint256 listingId => uint256 indexPlusOne) private _activeIndex;

    error InvalidNFT();
    error InvalidPrice();
    error ListingExists();
    error ListingNotFound();
    error NotSeller();
    error NFTNotOwned();
    error MarketplaceNotApproved();
    error ListingNoLongerValid();
    error IncorrectPayment();
    error InvalidRoyalty();
    error PaymentFailed();
    error InvalidPagination();

    event NFTListed(
        uint256 indexed listingId,
        address indexed nft,
        uint256 indexed tokenId,
        address seller,
        uint256 price
    );
    event ListingPriceUpdated(
        uint256 indexed listingId,
        address indexed nft,
        uint256 indexed tokenId,
        uint256 oldPrice,
        uint256 newPrice
    );
    event ListingCancelled(uint256 indexed listingId, address indexed nft, uint256 indexed tokenId);
    event NFTSold(
        uint256 indexed listingId,
        address indexed nft,
        uint256 indexed tokenId,
        address seller,
        address buyer,
        uint256 price,
        address royaltyReceiver,
        uint256 royaltyAmount
    );

    function listNFT(address nftAddress, uint256 tokenId, uint256 price)
        external
        nonReentrant
        returns (uint256 listingId)
    {
        if (nftAddress.code.length == 0) revert InvalidNFT();
        if (price == 0) revert InvalidPrice();
        if (listingForToken[nftAddress][tokenId] != 0) revert ListingExists();

        IERC721 nft = IERC721(nftAddress);
        if (nft.ownerOf(tokenId) != msg.sender) revert NFTNotOwned();
        if (
            nft.getApproved(tokenId) != address(this) &&
            !nft.isApprovedForAll(msg.sender, address(this))
        ) {
            revert MarketplaceNotApproved();
        }

        listingId = nextListingId++;
        _listings[listingId] = Listing(msg.sender, nftAddress, tokenId, price);
        listingForToken[nftAddress][tokenId] = listingId;
        _activeListingIds.push(listingId);
        _activeIndex[listingId] = _activeListingIds.length;
        emit NFTListed(listingId, nftAddress, tokenId, msg.sender, price);
    }

    function buyNFT(uint256 listingId) external payable nonReentrant {
        Listing memory listing = _listings[listingId];
        if (listing.seller == address(0)) revert ListingNotFound();
        if (msg.value != listing.price) revert IncorrectPayment();

        IERC721 nft = IERC721(listing.nft);
        if (nft.ownerOf(listing.tokenId) != listing.seller) revert ListingNoLongerValid();
        if (
            nft.getApproved(listing.tokenId) != address(this) &&
            !nft.isApprovedForAll(listing.seller, address(this))
        ) {
            revert ListingNoLongerValid();
        }

        (address royaltyReceiver, uint256 royaltyAmount) = _royaltyFor(
            listing.nft,
            listing.tokenId,
            listing.price
        );
        if (
            royaltyAmount > listing.price ||
            royaltyAmount > 0 && royaltyReceiver == address(this)
        ) {
            revert InvalidRoyalty();
        }

        delete _listings[listingId];
        delete listingForToken[listing.nft][listing.tokenId];
        _removeActiveListing(listingId);

        uint256 sellerProceeds = listing.price - royaltyAmount;
        if (royaltyAmount > 0) _sendPayment(royaltyReceiver, royaltyAmount);
        _sendPayment(listing.seller, sellerProceeds);
        nft.safeTransferFrom(listing.seller, msg.sender, listing.tokenId);

        emit NFTSold(
            listingId,
            listing.nft,
            listing.tokenId,
            listing.seller,
            msg.sender,
            listing.price,
            royaltyReceiver,
            royaltyAmount
        );
    }

    function cancelListing(uint256 listingId) external nonReentrant {
        Listing memory listing = _listings[listingId];
        if (listing.seller == address(0)) revert ListingNotFound();
        if (listing.seller != msg.sender) revert NotSeller();

        _clearListing(listingId, listing);
        emit ListingCancelled(listingId, listing.nft, listing.tokenId);
    }

    function updatePrice(uint256 listingId, uint256 newPrice) external nonReentrant {
        if (newPrice == 0) revert InvalidPrice();
        Listing storage listing = _listings[listingId];
        if (listing.seller == address(0)) revert ListingNotFound();
        if (listing.seller != msg.sender) revert NotSeller();

        IERC721 nft = IERC721(listing.nft);
        if (nft.ownerOf(listing.tokenId) != listing.seller) revert ListingNoLongerValid();
        if (
            nft.getApproved(listing.tokenId) != address(this) &&
            !nft.isApprovedForAll(listing.seller, address(this))
        ) {
            revert ListingNoLongerValid();
        }

        uint256 oldPrice = listing.price;
        listing.price = newPrice;
        emit ListingPriceUpdated(
            listingId,
            listing.nft,
            listing.tokenId,
            oldPrice,
            newPrice
        );
    }

    function getListing(uint256 listingId) external view returns (Listing memory) {
        return _listings[listingId];
    }

    function getActiveListings(uint256 offset, uint256 limit)
        external
        view
        returns (Listing[] memory listings)
    {
        if (limit == 0 || limit > MAX_PAGE_SIZE || offset > _activeListingIds.length) {
            revert InvalidPagination();
        }

        uint256 end = offset + limit;
        if (end > _activeListingIds.length) end = _activeListingIds.length;
        listings = new Listing[](end - offset);
        for (uint256 i = offset; i < end; i++) {
            listings[i - offset] = _listings[_activeListingIds[i]];
        }
    }

    function activeListingCount() external view returns (uint256) {
        return _activeListingIds.length;
    }

    function _royaltyFor(address nftAddress, uint256 tokenId, uint256 price)
        private
        view
        returns (address receiver, uint256 amount)
    {
        try IERC165(nftAddress).supportsInterface(type(IERC2981).interfaceId) returns (bool supported) {
            if (supported) {
                try IERC2981(nftAddress).royaltyInfo(tokenId, price) returns (
                    address royaltyReceiver,
                    uint256 royalty
                ) {
                    return (royaltyReceiver, royalty);
                } catch {
                    revert InvalidRoyalty();
                }
            }
        } catch {
            return (address(0), 0);
        }
    }

    function _sendPayment(address recipient, uint256 amount) private {
        if (amount == 0) return;
        (bool success,) = payable(recipient).call{value: amount}("");
        if (!success) revert PaymentFailed();
    }

    function _clearListing(uint256 listingId, Listing memory listing) private {
        delete _listings[listingId];
        delete listingForToken[listing.nft][listing.tokenId];
        _removeActiveListing(listingId);
    }

    function _removeActiveListing(uint256 listingId) private {
        uint256 indexPlusOne = _activeIndex[listingId];
        if (indexPlusOne == 0) revert ListingNotFound();
        uint256 index = indexPlusOne - 1;
        uint256 lastIndex = _activeListingIds.length - 1;
        if (index != lastIndex) {
            uint256 movedListingId = _activeListingIds[lastIndex];
            _activeListingIds[index] = movedListingId;
            _activeIndex[movedListingId] = index + 1;
        }
        _activeListingIds.pop();
        delete _activeIndex[listingId];
    }
}
